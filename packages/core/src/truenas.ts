// Optional subpath. No RPC interface, credential or filesystem client is exported.
import { within } from './action.js';
import { command, type CommandRunner } from './host.js';
import { assertMount, verifyProtectedPathAcl } from './host-checks.js';
import { parseStrictJson } from './json.js';

export interface TrueNasProfile {
  endpoint: string;
  username: string;
  uid: number;
  roots: readonly string[];
  timeoutMs: number;
  /** Exact effective roles reviewed on this host. A role can grant more than these helpers use. */
  approvedRoles: readonly string[];
  completeVisibilityVerified: boolean;
  allowCreate: boolean;
  allowSetPerm: boolean;
}
export interface TrueNasConnection {
  close(): void;
}
export interface TrueNasPermissions {
  uid: number;
  gid: number;
  mode: string;
}
type Source = 'LOCAL' | 'INHERITED' | 'DEFAULT';
export interface TrueNasRequest {
  name: string;
  encrypted: boolean;
  /** Expected ancestor key root, required for inherited encryption. */
  encryptionRoot?: string;
  compression?: 'LZ4' | 'OFF' | 'ZSTD';
  compressionSource?: 'LOCAL' | 'INHERITED';
  quotaBytes?: number | null;
  recordSize?: '128K' | '1M';
  root?: TrueNasPermissions;
  existingModes?: readonly string[];
}
export interface TrueNasAuthorization {
  reuse: boolean;
  create: boolean;
  initialize: boolean;
  /** Trusted caller holds an exclusive lock covering creation and all root path checks. */
  exclusive: boolean;
  parentTraversalVerified: boolean;
}
export interface TrueNasDataset {
  name: string;
  mountpoint: string;
  encrypted: boolean;
  encryptionRoot: string | null;
  locked: boolean;
  readonly: boolean;
  aclType: string;
  aclMode: string;
  caseSensitivity: string;
  compression: string;
  compressionSource: Source;
  quotaBytes: number | null;
  recordBytes: number;
  creation: string;
}
type Mutation = 'not-submitted' | 'confirmed' | 'failed' | 'unknown';
export interface TrueNasResult {
  name: string;
  status: 'existing-compatible' | 'created-and-verified' | 'absent' | 'conflict' | 'failed' | 'unverified';
  stage: 'inspect' | 'parent' | 'path' | 'create' | 'verify' | 'permissions' | 'job' | 'complete';
  creation: Mutation;
  permissions: Mutation;
  jobId?: number;
  dataset?: TrueNasDataset;
  root?: TrueNasPermissions;
  differences: string[];
  requiredMount: { source: string; destination: string; writable: true };
  peripheryAccess: 'unverified';
  workloadAccess: 'unverified';
}

type Row = Record<string, unknown>;
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid or incomplete TrueNAS input or evidence');
}
function row(value: unknown, keys?: string[]): Row {
  requireValid(value !== null && typeof value === 'object' && !Array.isArray(value));
  if (keys) requireValid(Object.keys(value).every((k) => keys.includes(k)));
  return value as Row;
}
// auth.login_ex can encode privilege.roles as a JSON array or a TrueNAS set.
function parseLoginRoles(value: unknown): string[] {
  if (!Array.isArray(value)) {
    const wrapper = row(value, ['$set']);
    requireValid(Object.hasOwn(wrapper, '$set'));
    value = wrapper.$set;
  }
  requireValid(
    Array.isArray(value) &&
      value.length > 0 &&
      value.every((role) => typeof role === 'string' && /^[A-Z0-9_]+$/.test(role) && role !== 'FULL_ADMIN') &&
      new Set(value).size === value.length,
  );
  return value;
}
function id(n: unknown): n is number {
  return Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) < 2147483647;
}
function mode(s: unknown): s is string {
  return typeof s === 'string' && /^0[0-7]{3}$/.test(s) && s !== '0000';
}
function validName(s: unknown): asserts s is string {
  requireValid(typeof s === 'string' && s.length <= 200);
  const parts = s.split('/');
  requireValid(
    parts.length >= 2 &&
      parts.length <= 32 &&
      /^[A-Za-z]/.test(s) &&
      !/^(?:boot-pool|freenas-boot|mirror|raidz|draid|spare|log|cache|special|dedup)/i.test(parts[0]!) &&
      parts.every((p) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(p) && !/^ix-app/i.test(p)),
  );
}
function snapshot<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    throw new Error('Invalid TrueNAS input');
  }
}
// Only Toolkit-authored reasons may cross the connection boundary. Never
// forward native messages, close reasons, RPC bodies or profile values.
class TrueNasFailure extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new TrueNasFailure(reason);
}
function safeReason(error: unknown, fallback: string): string {
  return error instanceof TrueNasFailure ? error.reason : fallback;
}

// Appliance releases and middleware API revisions have independent version numbers.
const releases = new Map([
  ['/api/v25.04.2', 'TrueNAS-25.04.2.6'],
  ['/api/v25.10.5', 'TrueNAS-25.10.8'],
]);
function validateProfile(p: TrueNasProfile, managed: boolean) {
  row(p, [
    'endpoint',
    'username',
    'uid',
    'roots',
    'timeoutMs',
    'approvedRoles',
    'completeVisibilityVerified',
    'allowCreate',
    'allowSetPerm',
  ]);
  check(
    typeof p.endpoint === 'string' && /^wss:\/\/[a-z0-9.-]+(?::[0-9]+)?\/api\/v[0-9.]+$/.test(p.endpoint),
    'TrueNAS profile: invalid WSS endpoint',
  );
  let url: URL;
  try {
    url = new URL(p.endpoint);
  } catch {
    throw new TrueNasFailure('TrueNAS profile: invalid WSS endpoint');
  }
  const expectedRelease = releases.get(url.pathname);
  check(url.href === p.endpoint, 'TrueNAS profile: noncanonical endpoint');
  check(expectedRelease !== undefined, 'TrueNAS profile: unsupported API revision');
  check(
    typeof p.username === 'string' && /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(p.username),
    'TrueNAS profile: invalid username',
  );
  check(id(p.uid) && p.uid > 0, 'TrueNAS profile: invalid UID');
  check(Number.isInteger(p.timeoutMs) && p.timeoutMs >= 1 && p.timeoutMs <= 300000, 'TrueNAS profile: invalid timeout');
  check(Array.isArray(p.roots) && p.roots.length > 0 && p.roots.length <= 32, 'TrueNAS profile: invalid roots');
  try {
    for (const root of p.roots) validName(root);
  } catch {
    throw new TrueNasFailure('TrueNAS profile: invalid root dataset name');
  }
  check(p.roots.every((r) => !p.roots.some((other) => r.startsWith(other + '/'))), 'TrueNAS profile: overlapping roots');
  check(
    Array.isArray(p.approvedRoles) &&
      p.approvedRoles.length > 0 &&
      p.approvedRoles.every((r) => typeof r === 'string' && /^[A-Z0-9_]+$/.test(r) && r !== 'FULL_ADMIN'),
    'TrueNAS profile: invalid or prohibited approved roles',
  );
  check(
    [p.completeVisibilityVerified, p.allowCreate, p.allowSetPerm].every((x) => typeof x === 'boolean') &&
      (!p.allowSetPerm || p.allowCreate) &&
      (!p.allowCreate || p.completeVisibilityVerified || managed),
    'TrueNAS profile: invalid visibility or mutation policy',
  );
  return expectedRelease;
}
function validateRequest(q: TrueNasRequest, a?: ManagedAuthorization, managed = false) {
  row(q, [
    'name',
    'encrypted',
    'encryptionRoot',
    'compression',
    'compressionSource',
    'quotaBytes',
    'recordSize',
    'root',
    'existingModes',
  ]);
  validName(q.name);
  requireValid(typeof q.encrypted === 'boolean');
  if (q.encrypted) {
    requireValid(
      typeof q.encryptionRoot === 'string' &&
        q.encryptionRoot.length > 0 &&
        q.name.startsWith(q.encryptionRoot + '/'),
    );
  } else requireValid(!('encryptionRoot' in q));
  if ('compression' in q) requireValid(['LZ4', 'OFF', 'ZSTD'].includes(q.compression!));
  if ('compressionSource' in q)
    requireValid(q.compression && ['LOCAL', 'INHERITED'].includes(q.compressionSource!));
  if ('quotaBytes' in q)
    requireValid(q.quotaBytes === null || (Number.isSafeInteger(q.quotaBytes) && q.quotaBytes! >= 1073741824));
  if ('recordSize' in q) requireValid(q.recordSize === '128K' || q.recordSize === '1M');
  if ('root' in q) {
    row(q.root, ['uid', 'gid', 'mode']);
    requireValid(q.root && id(q.root.uid) && id(q.root.gid) && mode(q.root.mode));
  }
  if ('existingModes' in q)
    requireValid(
      q.root &&
        Array.isArray(q.existingModes) &&
        q.existingModes.length <= 8 &&
        Array.from(q.existingModes).every(mode),
    );
  if (a !== undefined) {
    const flags = ['reuse', 'create', 'initialize'];
    if (!managed) flags.push('exclusive', 'parentTraversalVerified');
    const input = row(a, flags);
    requireValid(flags.every((k) => typeof input[k] === 'boolean') && (!a.initialize || (a.create && q.root)));
  }
}

type Method =
  | 'auth.login_ex'
  | 'system.version'
  | 'pool.dataset.query'
  | 'pool.dataset.create'
  | 'filesystem.stat'
  | 'filesystem.statfs'
  | 'filesystem.getacl'
  | 'filesystem.listdir'
  | 'filesystem.mkdir'
  | 'filesystem.setperm'
  | 'core.get_jobs';
function filter(key: 'id' | 'name', value: string | number) {
  const match = [key, '=', value];
  return [match];
}
class Denied extends TrueNasFailure {
  constructor(reason = 'TrueNAS operation denied') {
    super(reason);
  }
}
class MissingPath extends Error {}
class Conflict extends Error {}
function compatible(ok: unknown, field: string): asserts ok {
  if (!ok) throw new Conflict(field);
}

// WebSocket implementations may expose only an opaque Event. Map known codes
// to fixed labels, never echo an exception, certificate, URL or close payload.
function transportReason(event: Event): string {
  const error = (event as { error?: { code?: unknown; cause?: { code?: unknown } } }).error;
  switch (error?.cause?.code ?? error?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'DNS lookup failed';
    case 'ECONNREFUSED':
      return 'connection refused';
    case 'ETIMEDOUT':
      return 'connection timed out';
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return 'TLS certificate hostname mismatch';
    case 'CERT_HAS_EXPIRED':
      return 'TLS certificate expired';
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
      return 'TLS certificate trust failed';
    default:
      return 'WebSocket transport error';
  }
}

// One outstanding request and one monotonic deadline for the entire connection.
class Session {
  private socket: WebSocket;
  private serial = 0;
  private end: number;
  private timer: ReturnType<typeof setTimeout>;
  private pending:
    | { statPath?: string; resolve: (value: unknown) => void; reject: (reason: Error) => void }
    | undefined;
  private closed = false;
  private operation: Method | 'WebSocket handshake' = 'WebSocket handshake';
  busy = false;
  readonly opened: Promise<void>;
  constructor(readonly profile: TrueNasProfile) {
    this.end = performance.now() + profile.timeoutMs;
    const ws = (this.socket = new WebSocket(profile.endpoint));
    this.timer = setTimeout(() => this.close('deadline exceeded'), profile.timeoutMs);
    this.opened = new Promise<void>((resolve, reject) => {
      ws.onopen = () => {
        if (ws.url !== profile.endpoint) return this.close('endpoint changed');
        if (ws.readyState !== 1 || this.closed) return this.close('socket not open');
        this.pending = undefined;
        resolve();
      };
      ws.onerror = (event) => this.close(transportReason(event));
      ws.onclose = () => this.close('WebSocket closed unexpectedly');
      this.pending = { resolve: () => {}, reject };
    });
    ws.onmessage = (event) => {
      try {
        const p = this.pending;
        if (performance.now() >= this.end) return this.close('deadline exceeded');
        requireValid(
          p &&
            this.serial > 0 &&
            typeof event.data === 'string' &&
            event.data.length <= 524288 &&
            new TextEncoder().encode(event.data).length <= 524288,
        );
        const msg = row(parseStrictJson(event.data), ['jsonrpc', 'id', 'error', 'result']);
        requireValid(msg.jsonrpc === '2.0' && msg.id === this.serial && 'error' in msg !== 'result' in msg);
        if ('error' in msg) {
          const e = row(msg.error);
          const data = row(e.data);
          if (
            Number.isInteger(e.code) &&
            Number(e.code) < 0 &&
            typeof e.message === 'string' &&
            ((data.error === 13 && data.errname === 'EACCES') || (data.error === 1 && data.errname === 'EPERM'))
          ) {
            p.reject(new Denied('TrueNAS ' + this.operation + ': permission denied'));
          } else if (
            p.statPath &&
            e.code === -32001 &&
            e.message === 'Method call error' &&
            data.error === 2 &&
            data.errname === 'ENOENT' &&
            data.reason === '[ENOENT] Path ' + p.statPath + ' not found'
          ) {
            p.reject(new MissingPath());
          } else {
            this.close('RPC returned an error');
            return;
          }
        } else p.resolve(msg.result);
        this.pending = undefined;
      } catch {
        this.close('invalid or unexpected RPC response');
      }
    };
  }
  close(reason = 'request interrupted') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.pending?.reject(new TrueNasFailure('TrueNAS ' + this.operation + ': ' + reason));
    this.pending = undefined;
    const ws = this.socket;
    ws.onmessage = ws.onerror = ws.onclose = ws.onopen = null;
    try {
      ws.close();
    } catch {
      /* never expose a native error */
    }
  }
  call(method: Method, params: unknown[], submitted?: () => void): Promise<unknown> {
    check(!this.closed && this.socket.readyState === 1, 'TrueNAS ' + method + ': socket not open');
    check(performance.now() < this.end, 'TrueNAS ' + method + ': deadline exceeded');
    check(this.serial < 256 && !this.pending, 'TrueNAS ' + method + ': request limit or outstanding request');
    this.operation = method;
    const payload = JSON.stringify({ jsonrpc: '2.0', id: ++this.serial, method, params });
    requireValid(payload.length <= 16384);
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      if (method === 'filesystem.stat' && typeof params[0] === 'string') this.pending.statPath = params[0];
      try {
        submitted?.();
        this.socket.send(payload);
      } catch {
        this.close('WebSocket send failed');
      }
    });
  }
  async query(name: string) {
    const dataset = await this.lookup(name);
    requireValid(dataset || this.profile.completeVisibilityVerified);
    return dataset;
  }
  // Internal raw lookup. A negative result alone never authorizes a create.
  async lookup(name: string) {
    const result = await this.call('pool.dataset.query', [
      filter('id', name),
      { extra: { retrieve_children: false, retrieve_user_props: false } },
    ]);
    requireValid(Array.isArray(result) && result.length <= 1);
    if (!result.length) return null;
    return normalize(result[0], name);
  }
}
const sessions = new WeakMap<TrueNasConnection, Session>();

/** Use only from a trusted runtime with verified, non-redirecting native WSS and normal certificate checks. */
export async function connectTrueNas(profile: TrueNasProfile, apiKey: string): Promise<TrueNasConnection> {
  return openConnection(profile, apiKey, false);
}
async function openConnection(
  profile: TrueNasProfile,
  apiKey: string,
  managed: boolean,
): Promise<TrueNasConnection> {
  let session: Session | undefined;
  let failure = 'TrueNAS profile: invalid connection configuration';
  try {
    const p = snapshot(profile);
    const runtime = globalThis as {
      process?: { versions?: { node?: string }; env?: Record<string, string> };
      Deno?: unknown;
    };
    if (!runtime.Deno && runtime.process?.versions?.node)
      check(runtime.process.env?.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TrueNAS profile: TLS verification disabled');
    const expectedRelease = validateProfile(p, managed);
    check(typeof apiKey === 'string' && /^[!-~]{1,4096}$/.test(apiKey), 'TrueNAS authentication: invalid API key format');
    failure = 'TrueNAS WebSocket initialization failed';
    session = new Session(p);
    await session.opened;
    failure = 'TrueNAS authentication: invalid login response';
    const auth = row(
      await session.call('auth.login_ex', [
        {
          mechanism: 'API_KEY_PLAIN',
          username: p.username,
          api_key: apiKey,
          login_options: { user_info: true },
        },
      ]),
    );
    const login = 'TrueNAS authentication: ';
    if (auth.response_type !== 'SUCCESS') {
      switch (auth.response_type) {
        case 'EXPIRED': throw new TrueNasFailure(login + 'credentials expired');
        case 'AUTH_ERR': throw new TrueNasFailure(login + 'credentials rejected');
        case 'OTP_REQUIRED': throw new TrueNasFailure(login + 'additional authentication required');
        default: throw new TrueNasFailure(login + 'login did not succeed');
      }
    }
    failure = login + 'missing or invalid user information';
    const user = row(auth.user_info);
    check(user.pw_name === p.username, login + 'username mismatch');
    check(user.pw_uid === p.uid, login + 'UID mismatch');
    failure = login + 'missing, invalid or prohibited role list';
    const roles = parseLoginRoles(row(user.privilege).roles);
    check(roles.every((r) => p.approvedRoles.includes(r)), login + 'account has unapproved roles');
    check(p.approvedRoles.every((r) => roles.includes(r)), login + 'account lacks approved roles');
    check(roles.length === p.approvedRoles.length, login + 'approved role count mismatch');
    check(roles.includes('DATASET_READ'), login + 'DATASET_READ required');
    check(roles.includes('FILESYSTEM_ATTRS_READ'), login + 'FILESYSTEM_ATTRS_READ required');
    check(!p.allowCreate || roles.includes('DATASET_WRITE'), login + 'DATASET_WRITE required');
    check(!p.allowSetPerm || roles.includes('FILESYSTEM_ATTRS_WRITE'), login + 'FILESYSTEM_ATTRS_WRITE required');
    failure = 'TrueNAS version check failed';
    const release = await session.call('system.version', []);
    check(typeof release === 'string', failure + ': invalid release response');
    check(release === expectedRelease, failure + ': appliance release does not match the configured API revision');
    return connected(session);
  } catch (error) {
    session?.close();
    throw new TrueNasFailure(safeReason(error, failure));
  }
}
// Keep the handle's closure separate from the authentication frame.
function connected(session: Session): TrueNasConnection {
  const handle = Object.freeze({
    close: () => {
      session.close();
      sessions.delete(handle);
    },
  });
  sessions.set(handle, session);
  return handle;
}
function acquire(handle: TrueNasConnection, name: string) {
  validName(name);
  const s = sessions.get(handle);
  requireValid(s && !s.busy && s.profile.roots.some((r) => name.startsWith(r + '/')));
  s.busy = true;
  return s;
}
export async function inspectTrueNasDataset(
  handle: TrueNasConnection,
  name: string,
): Promise<TrueNasDataset | null> {
  const s = acquire(handle, name);
  try {
    return await s.query(name);
  } catch (error) {
    throw new Error(safeReason(error, 'TrueNAS dataset inspection unverified'));
  } finally {
    s.busy = false;
  }
}

function normalize(raw: unknown, name: string): TrueNasDataset {
  const d = row(raw);
  requireValid(d.id === name && d.name === name && d.pool === name.split('/')[0]);
  compatible(d.type === 'FILESYSTEM', 'type');
  requireValid(
    typeof d.encrypted === 'boolean' && typeof d.locked === 'boolean' && typeof d.mountpoint === 'string',
  );
  compatible(d.mountpoint === '/mnt/' + name, 'mountpoint');
  const encryptionRoot = d.encryption_root;
  if (d.encrypted) {
    requireValid(
      typeof encryptionRoot === 'string' &&
        encryptionRoot.length > 0 &&
        (name === encryptionRoot || name.startsWith(encryptionRoot + '/')) &&
        d.key_loaded === !d.locked,
    );
  } else requireValid(encryptionRoot === null && !d.locked);
  function text(field: string, key = 'value') {
    const value = row(d[field])[key];
    requireValid(typeof value === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(value));
    return value;
  }
  const source = text('compression', 'source');
  requireValid(source === 'LOCAL' || source === 'INHERITED' || source === 'DEFAULT');
  const ro = text('readonly');
  requireValid(ro === 'ON' || ro === 'OFF');
  function bytes(field: string) {
    const raw = text(field, 'rawvalue');
    requireValid(/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)));
    return Number(raw);
  }
  const creation = text('creation', 'rawvalue');
  requireValid(/^\d+$/.test(creation));
  return {
    name,
    mountpoint: d.mountpoint,
    encrypted: d.encrypted,
    encryptionRoot: encryptionRoot as string | null,
    locked: d.locked,
    readonly: ro === 'ON',
    aclType: text('acltype'),
    aclMode: text('aclmode'),
    caseSensitivity: text('casesensitivity'),
    compression: text('compression'),
    compressionSource: source,
    quotaBytes: bytes('quota') || null,
    recordBytes: bytes('recordsize'),
    creation,
  };
}
function checkDataset(d: TrueNasDataset, q: TrueNasRequest, parent = false) {
  compatible(!d.locked, 'locked');
  compatible(!d.readonly, 'readonly');
  compatible(d.encrypted === q.encrypted, 'encrypted');
  compatible(d.encryptionRoot === (q.encryptionRoot ?? null), 'encryptionRoot');
  compatible(d.aclType === 'POSIX' && d.aclMode === 'DISCARD', 'aclType/aclMode');
  compatible(d.caseSensitivity === 'SENSITIVE', 'caseSensitivity');
  if (parent && q.compressionSource !== 'INHERITED') return;
  if (q.compression) compatible(d.compression === q.compression, 'compression');
  if (parent) return;
  if (q.compressionSource) compatible(d.compressionSource === q.compressionSource, 'compressionSource');
  if ('quotaBytes' in q) compatible(d.quotaBytes === q.quotaBytes, 'quotaBytes');
  if (q.recordSize) compatible(d.recordBytes === (q.recordSize === '1M' ? 1048576 : 131072), 'recordSize');
}
function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
async function rootEvidence(s: Session, d: TrueNasDataset, path = d.mountpoint) {
  const stat = row(await s.call('filesystem.stat', [path]));
  return pathEvidence(s, d, path, stat, 'DIRECTORY');
}

async function pathEvidence(s: Session, d: TrueNasDataset, path: string, stat: Row, kind: 'DIRECTORY' | 'FILE') {
  const typeBits = kind === 'DIRECTORY' ? 0o40000 : 0o100000;
  compatible(
    stat.type === kind &&
      (kind !== 'FILE' || stat.nlink === 1) &&
      stat.realpath === path &&
      stat.is_mountpoint === (path === d.mountpoint) &&
      stat.is_ctldir === false,
    'mount',
  );
  compatible(stat.acl === false, 'extended ACL');
  requireValid(
    id(stat.uid) &&
      id(stat.gid) &&
      typeof stat.mode === 'number' &&
      Number.isInteger(stat.mode) &&
      stat.mode >= typeBits &&
      stat.mode <= typeBits + 0o777,
  );
  const mount = row(await s.call('filesystem.statfs', [path]));
  compatible(
    mount.source === d.name &&
      mount.dest === d.mountpoint &&
      mount.fstype === 'zfs' &&
      Array.isArray(mount.flags) &&
      mount.flags.includes('RW') &&
      !mount.flags.includes('RO'),
    'mount source or flags',
  );
  requireValid(
    typeof mount.fsid === 'string' &&
      mount.fsid.length > 0 &&
      positiveInteger(stat.dev) &&
      positiveInteger(stat.inode) &&
      positiveInteger(stat.mount_id),
  );
  const acl = row(await s.call('filesystem.getacl', [path, true, false]));
  compatible(
    acl.path === path &&
      acl.uid === stat.uid &&
      acl.gid === stat.gid &&
      acl.acltype === 'POSIX1E' &&
      acl.trivial === true &&
      Array.isArray(acl.acl) &&
      acl.acl.length === 3,
    'root ACL',
  );
  const tags = new Set(['USER_OBJ', 'GROUP_OBJ', 'OTHER']);
  for (const entry of acl.acl) {
    const ace = row(entry);
    compatible(
      ace.default === false && typeof ace.tag === 'string' && tags.delete(ace.tag),
      'extended or default ACL',
    );
    const bits = (stat.mode >> (ace.tag === 'USER_OBJ' ? 6 : ace.tag === 'GROUP_OBJ' ? 3 : 0)) & 7;
    const perms = row(ace.perms);
    compatible(
      perms.READ === !!(bits & 4) && perms.WRITE === !!(bits & 2) && perms.EXECUTE === !!(bits & 1),
      'ACL mode',
    );
  }
  return {
    dev: stat.dev,
    inode: stat.inode,
    mountId: stat.mount_id,
    identity: JSON.stringify([
      d.name,
      d.creation,
      d.encryptionRoot,
      mount.fsid,
      stat.dev,
      stat.mount_id,
      stat.inode,
    ]),
    permissions: { uid: stat.uid, gid: stat.gid, mode: '0' + (stat.mode & 0o777).toString(8).padStart(3, '0') },
  };
}
async function empty(s: Session, path: string, child?: string) {
  const found = await s.call('filesystem.listdir', [
    path,
    child ? filter('name', child) : [],
    { limit: 1, select: ['name'] },
  ]);
  requireValid(Array.isArray(found));
  compatible(found.length === 0, child ? 'mount path exists' : 'root is not empty');
}
async function waitForJob(
  s: Session,
  job: number,
  path: string,
  r: Pick<TrueNasResult, 'jobId' | 'stage' | 'permissions'>,
) {
  r.jobId = job;
  r.stage = 'job';
  for (let i = 0; i < 120; i++) {
    const jobs = await s.call('core.get_jobs', [filter('id', job), {}]);
    requireValid(Array.isArray(jobs) && jobs.length === 1);
    const j = row(jobs[0]);
    requireValid(
      j.id === job &&
        j.method === 'filesystem.setperm' &&
        Array.isArray(j.arguments) &&
        j.arguments.length === 1 &&
        row(j.arguments[0]).path === path,
    );
    if (j.state === 'SUCCESS' && j.error === null) {
      r.permissions = 'confirmed';
      return;
    }
    if (j.state === 'FAILED' || j.state === 'ABORTED') {
      r.permissions = 'failed';
      throw new Denied(j.state === 'FAILED' ? 'TrueNAS permission job failed' : 'TrueNAS permission job aborted');
    }
    requireValid(j.state === 'WAITING' || j.state === 'RUNNING');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new TrueNasFailure('TrueNAS permission job polling limit reached');
}
function checkPermissions(r: TrueNasResult, q: TrueNasRequest, existing: boolean) {
  if (!q.root) return;
  requireValid(r.root);
  if (r.root.uid !== q.root.uid) r.differences.push('uid');
  if (r.root.gid !== q.root.gid) r.differences.push('gid');
  if (r.root.mode !== q.root.mode && !(existing && q.existingModes?.includes(r.root.mode)))
    r.differences.push('mode');
  if (r.differences.length) throw new Conflict('');
}
type ManagedAuthorization = Omit<TrueNasAuthorization, 'parentTraversalVerified' | 'exclusive'>;
interface ManagedChecks {
  access: (name: string, identity: string) => Promise<void>;
  pending: () => Promise<boolean>;
}

// Both pinned API revisions support exact ID and ID-in queries. The second
// lookup must return the known parent in the same filtered result. Never
// infer appliance-wide visibility or cache this evidence for another target.
async function managedLookup(s: Session, parent: TrueNasDataset, name: string) {
  const exact = await s.lookup(name);
  const ids = ['id', 'in', [parent.name, name]];
  const rows = await s.call('pool.dataset.query', [
    [ids],
    { extra: { retrieve_children: false, retrieve_user_props: false } },
  ]);
  requireValid(Array.isArray(rows) && rows.length === (exact ? 2 : 1));
  const match = (d: TrueNasDataset) => {
    const matches = rows.filter((item) => row(item).id === d.name);
    requireValid(matches.length === 1 && JSON.stringify(normalize(matches[0], d.name)) === JSON.stringify(d));
  };
  match(parent);
  if (exact) {
    match(exact);
    return exact;
  }
  await empty(s, parent.mountpoint, name.slice(parent.name.length + 1));
  try {
    const stat = row(await s.call('filesystem.stat', ['/mnt/' + name]));
    requireValid(typeof stat.type === 'string');
  } catch (error) {
    if (error instanceof MissingPath) return null;
    throw error;
  }
  throw new Conflict('mount path exists');
}

async function operate(
  handle: TrueNasConnection,
  request: TrueNasRequest,
  authorization?: TrueNasAuthorization | ManagedAuthorization,
  managed?: ManagedChecks,
): Promise<TrueNasResult> {
  const q = snapshot(request),
    a = snapshot(authorization);
  validateRequest(q, a, !!managed);
  const { name } = q,
    path = '/mnt/' + name;
  const s = acquire(handle, name);
  const r: TrueNasResult = {
    name,
    status: 'unverified',
    stage: 'inspect',
    creation: 'not-submitted',
    permissions: 'not-submitted',
    differences: [],
    requiredMount: { source: path, destination: path, writable: true },
    peripheryAccess: 'unverified',
    workloadAccess: 'unverified',
  };
  try {
    const parentName = name.slice(0, name.lastIndexOf('/'));
    const readParent = async () => {
      const parent = await s.query(parentName);
      compatible(parent, 'parent missing');
      checkDataset(parent, q, true);
      const evidence = await rootEvidence(s, parent);
      compatible((parseInt(evidence.permissions.mode, 8) & 0o022) === 0, 'writable parent');
      return { parent, evidence };
    };
    let preflight: Awaited<ReturnType<typeof readParent>> | undefined;
    if (managed) {
      r.stage = 'parent';
      preflight = await readParent();
      await managed.access(
        parentName,
        JSON.stringify([preflight.parent, preflight.evidence.identity, preflight.evidence.permissions]),
      );
      r.stage = 'inspect';
    }
    const existing = preflight ? await managedLookup(s, preflight.parent, name) : await s.query(name);
    if (existing) {
      r.dataset = existing;
      if (a) compatible(a.reuse, 'reuse disabled');
      checkDataset(existing, q);
      const existingRoot = await rootEvidence(s, existing);
      r.root = existingRoot.permissions;
      checkPermissions(r, q, true);
      if (managed) {
        r.stage = 'verify';
        await managed.access(name, JSON.stringify([existing, existingRoot.identity, existingRoot.permissions]));
      }
      r.stage = 'complete';
      r.status = 'existing-compatible';
      return r;
    }
    if (!a?.create) {
      r.status = 'absent';
      return r;
    }
    if (
      !s.profile.allowCreate ||
      (!managed && !('parentTraversalVerified' in a && a.parentTraversalVerified && a.exclusive)) ||
      (a.initialize && !s.profile.allowSetPerm)
    )
      throw new Denied();
    if (managed) {
      r.stage = 'path';
      if ((await within(managed.pending, s.profile.timeoutMs)) !== true)
        blocked('exclusive access and pending checkpoint required');
    }
    r.stage = 'parent';
    const { parent, evidence: parentRoot } = await readParent();
    r.stage = 'path';
    if (managed) {
      requireValid(preflight && parentRoot.identity === preflight.evidence.identity);
      await managed.access(parentName, JSON.stringify([parent, parentRoot.identity, parentRoot.permissions]));
      compatible(!(await managedLookup(s, parent, name)), 'target appeared');
    } else {
      await empty(s, parent.mountpoint, name.slice(parentName.length + 1));
    }
    const payload = {
      name,
      type: 'FILESYSTEM',
      share_type: 'GENERIC',
      create_ancestors: false,
      inherit_encryption: true,
      acltype: 'POSIX',
      aclmode: 'DISCARD',
      casesensitivity: 'SENSITIVE',
      ...(q.compression && q.compressionSource !== 'INHERITED' ? { compression: q.compression } : {}),
      ...('quotaBytes' in q ? { quota: q.quotaBytes } : {}),
      ...(q.recordSize ? { recordsize: q.recordSize } : {}),
    };
    r.stage = 'create';
    const response = await s.call('pool.dataset.create', [payload], () => {
      r.creation = 'unknown';
    });
    const acknowledged = normalize(response, name);
    r.creation = 'confirmed';
    r.dataset = acknowledged;
    r.stage = 'verify';
    checkDataset(acknowledged, q);
    compatible(acknowledged.encryptionRoot === parent.encryptionRoot, 'encryption inheritance');
    async function confirm() {
      const d = await s.query(name);
      requireValid(
        d && d.creation === acknowledged.creation && d.encryptionRoot === acknowledged.encryptionRoot,
      );
      r.dataset = d;
      checkDataset(d, q);
      const root = await rootEvidence(s, d);
      compatible(root.dev !== parentRoot.dev && root.mountId !== parentRoot.mountId, 'parent mount');
      r.root = root.permissions;
      return root.identity;
    }
    const identity = await confirm();

    if (q.root && a.initialize) {
      r.stage = 'permissions';
      // Check emptiness and a second independently observed mount immediately before setperm.
      await empty(s, path);
      requireValid((await confirm()) === identity);
      const job = await s.call(
        'filesystem.setperm',
        [
          {
            path,
            uid: q.root.uid,
            gid: q.root.gid,
            mode: q.root.mode,
            options: { recursive: false, traverse: false, stripacl: false },
          },
        ],
        () => {
          r.permissions = 'unknown';
        },
      );
      requireValid(id(job) && job > 0);
      await waitForJob(s, job, path, r);
      r.stage = 'verify';
      requireValid((await confirm()) === identity);
    }
    checkPermissions(r, q, false);
    if (managed) await managed.access(name, JSON.stringify([r.dataset, identity, r.root]));
    r.status = 'created-and-verified';
    r.stage = 'complete';
  } catch (error) {
    if (error instanceof TrueNasFailure) r.differences.push(error.reason);
    if (managed && error instanceof AccessBlocker) {
      r.differences.push(error.message);
    } else if (error instanceof Denied) {
      // A middleware permission error can occur after a partial write.
      r.status = r.creation === 'unknown' || r.permissions === 'unknown' ? 'unverified' : 'failed';
    } else if (error instanceof Conflict && r.creation !== 'unknown') {
      if (error.message) r.differences.push(error.message);
      r.status = 'conflict';
    }
    if (r.status === 'unverified' || r.permissions === 'unknown') handle.close();
  } finally {
    s.busy = false;
  }
  return r;
}
export function verifyTrueNasDataset(
  connection: TrueNasConnection,
  request: TrueNasRequest,
): Promise<TrueNasResult> {
  return operate(connection, request);
}
export function ensureTrueNasDataset(
  connection: TrueNasConnection,
  request: TrueNasRequest,
  authorization: TrueNasAuthorization,
): Promise<TrueNasResult> {
  requireValid(authorization !== undefined);
  return operate(connection, request, authorization);
}

/** Independent caller-supplied namespace. Bind the runner to the observed server and daemon before calling. */
export interface TrueNasAccess {
  name: string;
  namespace: 'periphery' | 'workload';
  server: string;
  daemon: string;
  uid: number;
  gid: number;
  groups: readonly number[];
  uidMap: string;
  gidMap: string;
  owners: readonly number[];
  timeoutMs: number;
  writeProbe: boolean;
}
// The host's / and /mnt need not be Periphery's directories. Query both Linux POSIX
// ACL attributes in the running namespace. Debian's perl-base supplies syscall.
// Use only the native 64-bit Linux ABIs shipped by Komodo 2.3.4. Require ENODATA
// for both names. Unsupported filesystems and permission errors are inconclusive.
const localAcl = String.raw`
use Config;
use Errno qw(ENODATA);
exit 2 unless $^O eq "linux" && $Config{ptrsize} == 8;
my $arch = $Config{archname};
my $nr = $arch =~ /^x86_64-linux-/ ? 192 : $arch =~ /^aarch64-linux-/ ? 9 : 0;
exit 2 unless $nr;
my ($path) = (shift =~ m{\A(/[A-Za-z0-9_./-]*)\z});
exit 2 unless defined $path;
for my $suffix (qw(access default)) {
  my $attr = "system.posix_acl_" . $suffix;
  my $rc = syscall($nr, $path, $attr, 0, 0);
  exit 1 if $rc >= 0;
  exit 2 unless $! == ENODATA;
}
print "clear\n";
`;

// Emit one ordered row per directory. Paths come from the validated request,
// never from the API. Local mount IDs are meaningful only within this namespace.
const namespaceWalk = String.raw`set -eu
export LC_ALL=C
owners=$1
shift
for f do
  fail() { printf 'blocked %s %s\n' "$f" "$1"; exit 0; }
  [ -d "$f" ] && [ ! -L "$f" ] && [ -x "$f" ] && [ "$(realpath -e -- "$f")" = "$f" ] || fail traversal
  meta=$(stat -c '%d %i %u %g %a' -- "$f") || fail stat
  owner=$(stat -c %u -- "$f") || fail stat
  case " $owners " in *" $owner "*) ;; *) fail owner;; esac
  mode=$(stat -c %a -- "$f") || fail stat
  [ "$((0$mode & 022))" -eq 0 ] || fail writable
  fs=$(stat -f -c %T -- "$f") || fail filesystem
  mid=$(findmnt -rn -T "$f" -o ID) || fail mount
  case "$fs" in
    zfs)
      origin=$(findmnt -rn -T "$f" -o SOURCE,TARGET,FSTYPE) || fail mount
      ;;
    overlayfs|tmpfs|ext2/ext3|xfs|btrfs)
      [ -x /usr/bin/perl ] || fail local_acl_unavailable
      result=$(/usr/bin/perl -T -e '${localAcl}' -- "$f" 2>/dev/null) || {
        case "$?" in 1) fail extended_acl;; *) fail local_acl_unavailable;; esac
      }
      [ "$result" = clear ] || fail local_acl_unavailable
      origin=local
      ;;
    *) fail filesystem;;
  esac
  [ "$(stat -c '%d %i %u %g %a' -- "$f")" = "$meta" ] || fail changed
  printf '%s %s %s %s %s\n' "$f" "$meta" "$mid" "$fs" "$origin"
done`;

class AccessBlocker extends Error {}
function blocked(reason: string): never {
  throw new AccessBlocker('Storage access unverified: ' + reason);
}

async function verifyPeripheryAcl(
  runner: CommandRunner,
  p: TrueNasAccess,
  connection: TrueNasConnection,
  left: () => number,
  identities?: ReadonlyMap<string, string>,
) {
  const s = sessions.get(connection);
  if (!s || s.busy || s.profile.allowCreate || s.profile.allowSetPerm || p.namespace !== 'periphery')
    blocked('a free read-only TrueNAS connection for Periphery is required');
  const root = s.profile.roots.find((r) => p.name === r || p.name.startsWith(r + '/'));
  if (!root) blocked('dataset outside approved roots');
  const dirs = ['/', '/mnt'];
  for (const segment of p.name.split('/')) dirs.push(dirs[dirs.length - 1] + '/' + segment);
  const walk = async () => {
    const result = await runner('sh', ['-c', namespaceWalk, 'sh', p.owners.join(' '), ...dirs], {
      timeoutMs: left(),
    });
    if (result?.code !== 0 || result.stderr !== '' || typeof result.stdout !== 'string')
      blocked('Periphery ancestry command failed');
    const rows = result.stdout.split('\n');
    if (rows.pop() !== '') blocked('incomplete Periphery ancestry');
    const failure = rows.at(-1)?.split(' ');
    if (
      failure?.[0] === 'blocked' &&
      failure[1] === dirs[rows.length - 1] &&
      /^(traversal|stat|owner|writable|filesystem|mount|extended_acl|local_acl_unavailable|changed)$/.test(
        failure[2] ?? '',
      )
    )
      blocked(failure[2] + ' at ' + failure[1]);
    if (rows.length !== dirs.length) blocked('incomplete Periphery ancestry');
    return rows;
  };
  s.busy = true;
  try {
    const before = await walk();
    const unmatched = new Map(identities);
    let mounted: { dataset: TrueNasDataset; mid: string; dev: string; hostMount: number } | undefined;
    for (const [i, dir] of dirs.entries()) {
      const [actual, dev, ino, uid, gid, mode, mid, fs, source, target, type, ...extra] = before[i]!.split(' ');
      if (
        actual !== dir ||
        ![dev, ino, uid, gid, mid].every((v) => /^\d+$/.test(v ?? '')) ||
        !mode ||
        !/^[0-7]{1,4}$/.test(mode) ||
        parseInt(mode, 8) & 0o022 ||
        !p.owners.includes(Number(uid)) ||
        extra.length
      )
        blocked('invalid directory metadata at ' + dir);
      if (fs !== 'zfs') {
        if (
          mounted ||
          i === dirs.length - 1 ||
          source !== 'local' ||
          target !== undefined ||
          !['overlayfs', 'tmpfs', 'ext2/ext3', 'xfs', 'btrfs'].includes(fs ?? '')
        )
          blocked('unexpected local filesystem at ' + dir);
        continue;
      }
      if (
        !source ||
        (source !== root && !source.startsWith(root + '/')) ||
        target !== '/mnt/' + source ||
        type !== 'zfs' ||
        (target !== dir && !dir.startsWith(target + '/'))
      )
        blocked('ZFS source, target or approved scope mismatch at ' + dir);
      try {
        left();
        const isRoot = target === dir;
        const dataset: TrueNasDataset | null | undefined = isRoot ? await s.query(source) : mounted?.dataset;
        if (
          !dataset ||
          dataset.name !== source ||
          dataset.locked ||
          dataset.readonly ||
          dataset.aclType !== 'POSIX'
        )
          blocked('missing, locked, read-only or non-POSIX dataset at ' + dir);
        const evidence = await rootEvidence(s, dataset, dir);
        if (isRoot && unmatched.has(source)) {
          if (unmatched.get(source) !== JSON.stringify([dataset, evidence.identity, evidence.permissions]))
            blocked('dataset changed at ' + dir);
          unmatched.delete(source);
        }
        const permissions = evidence.permissions;
        if (
          String(evidence.dev) !== dev ||
          String(evidence.inode) !== ino ||
          String(permissions.uid) !== uid ||
          String(permissions.gid) !== gid ||
          parseInt(permissions.mode, 8) !== parseInt(mode, 8)
        )
          blocked('TrueNAS and Periphery directory identity mismatch at ' + dir);
        if (isRoot) {
          if (mounted && (mid === mounted.mid || dev === mounted.dev || evidence.mountId === mounted.hostMount))
            blocked('indistinguishable child mount at ' + dir);
          mounted = { dataset, mid: mid!, dev: dev!, hostMount: evidence.mountId };
        } else if (
          !mounted ||
          mid !== mounted.mid ||
          dev !== mounted.dev ||
          evidence.mountId !== mounted.hostMount
        ) {
          blocked('unexpected mount boundary at ' + dir);
        }
      } catch (error) {
        if (error instanceof TrueNasFailure) blocked(error.reason);
        if (error instanceof AccessBlocker) throw error;
        blocked(
          (error instanceof Conflict ? error.message : 'TrueNAS dataset, mount or ACL evidence unavailable') +
            ' at ' +
            dir,
        );
      }
    }
    if (unmatched.size) blocked('expected dataset mount missing');
    if (mounted?.dataset.name !== p.name) blocked('exact child mount missing');
    const after = await walk();
    if (after.some((line, i) => line !== before[i])) blocked('Periphery ancestry or mount changed');
    return after[after.length - 1]!.split(' ').slice(1, 7).join(' ');
  } finally {
    s.busy = false;
  }
}

/** For catalog Periphery pass a dedicated read-only Core connection. The three-argument
 * form continues to require local getfacl and ZFS tools in the selected namespace. */
export async function verifyTrueNasAccess(
  runner: CommandRunner,
  expected: TrueNasAccess,
  observed: { server: string; daemon: string; namespace: 'periphery' | 'workload' },
  connection?: TrueNasConnection,
): Promise<{ namespace: 'periphery' | 'workload'; mount: string; write: 'verified' | 'untested' }> {
  return checkAccess(runner, expected, observed, connection);
}
async function checkAccess(
  runner: CommandRunner,
  expected: TrueNasAccess,
  observed: Parameters<typeof verifyTrueNasAccess>[2],
  connection?: TrueNasConnection,
  identities?: ReadonlyMap<string, string>,
  parentObservation?: { dev: string; inode: string; mid: string },
): Promise<Awaited<ReturnType<typeof verifyTrueNasAccess>>> {
  const p = snapshot(expected);
  validName(p.name);
  const path = '/mnt/' + p.name;
  requireValid(
    typeof runner === 'function' &&
      typeof p.server === 'string' &&
      p.server &&
      typeof p.daemon === 'string' &&
      p.daemon &&
      (p.namespace === 'periphery' || p.namespace === 'workload') &&
      observed?.namespace === p.namespace &&
      observed.server === p.server &&
      observed.daemon === p.daemon &&
      id(p.uid) &&
      id(p.gid) &&
      Array.isArray(p.groups) &&
      p.groups.length &&
      Array.from(p.groups).every(id) &&
      Array.isArray(p.owners) &&
      p.owners.length &&
      Array.from(p.owners).every(id) &&
      [p.uidMap, p.gidMap].every(
        (m) => typeof m === 'string' && m.length <= 4096 && /^\d+ \d+ \d+(\n\d+ \d+ \d+)*$/.test(m),
      ) &&
      typeof p.writeProbe === 'boolean' &&
      Number.isInteger(p.timeoutMs) &&
      p.timeoutMs > 0 &&
      p.timeoutMs <= 300000,
  );
  const end = performance.now() + p.timeoutMs;
  const left = () => {
    const ms = Math.floor(end - performance.now());
    requireValid(ms > 0);
    return ms;
  };
  let probing = false;
  let stage = 'exact ZFS mount';
  try {
    return await within(async () => {
      if (identities) {
        stage = 'Docker daemon identity';
        const daemon = await command(runner, 'docker', ['info', '--format', '{{.ID}}'], left());
        if (!/^[A-Za-z0-9:._-]+$/.test(p.daemon) || daemon.trim() !== p.daemon)
          blocked('Docker daemon identity mismatch');
        stage = 'exact ZFS mount';
      }
      await assertMount(runner, path, { source: p.name, target: path, fstype: 'zfs' }, left());
      let boundIdentity = '';
      stage = 'directory and ancestor ACLs';
      if (connection !== undefined) {
        boundIdentity = await verifyPeripheryAcl(runner, p, connection, left, identities);
        if (parentObservation) {
          const [dev, inode, , , , mid] = boundIdentity.split(' ');
          if (
            dev !== parentObservation.dev ||
            inode !== parentObservation.inode ||
            mid !== parentObservation.mid
          )
            blocked('parent mount changed during visibility check');
        }
      } else {
        const acl = await verifyProtectedPathAcl(runner, {
          path,
          kind: 'directory',
          owners: p.owners,
          filesystems: ['zfs', 'overlayfs', 'tmpfs', 'ext2/ext3', 'xfs', 'btrfs'],
          timeoutMs: left(),
        });
        requireValid(acl.runnerUid === p.uid && acl.state === 'present');
      }
      stage = 'runner identity, mappings, mount or access';
      const check = String.raw`set -eu
p=$1
[ "$(id -u)" = "$2" ] && [ "$(id -g)" = "$3" ] || exit 1
[ "$(id -G)" = "$4" ] || exit 1
[ "$(awk '{$1=$1;print}' /proc/self/uid_map)" = "$5" ] || exit 1
[ "$(awk '{$1=$1;print}' /proc/self/gid_map)" = "$6" ] || exit 1
[ "$(realpath -e -- "$p")" = "$p" ] && [ -d "$p" ] && [ -x "$p" ] && [ -w "$p" ] || exit 1
[ "$(findmnt -rn -M "$p" -o SOURCE,FSTYPE)" = "$7 zfs" ] || exit 1
flags=$(findmnt -rn -M "$p" -o OPTIONS)
case ",$flags," in *,ro,*) exit 1;; *,rw,*) ;; *) exit 1;; esac
if [ -n "$9" ]; then
  meta=$(stat -c '%d %i %u %g %a' -- "$p")
  mid=$(findmnt -rn -M "$p" -o ID)
  [ "$meta $mid" = "$9" ] || exit 1
fi
if [ "$8" = yes ]; then
  umask 077
  tmp=
  identity=
  cleanup() {
    [ -n "$tmp" ] && [ -n "$identity" ] || return 1
    [ ! -L "$tmp" ] && [ "$(stat -c '%d:%i:%h' -- "$tmp")" = "$identity" ] || return 1
    rm -- "$tmp"
  }
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  tmp=$(mktemp -- "$p/.toolkit-probe.XXXXXXXXXX")
  initial=$(stat -c '%d:%i:%h' -- "$tmp")
  [ ! -L "$tmp" ] && [ -f "$tmp" ] && [ "$(stat -c '%h' -- "$tmp")" = 1 ] || exit 1
  identity=$initial
  printf '%s' "$identity" > "$tmp"
  [ "$(cat -- "$tmp")" = "$identity" ] || exit 1
  cleanup
  trap - EXIT HUP INT TERM
fi
printf 'verified\n'`;
      const args = [
        '-c',
        check,
        'sh',
        path,
        String(p.uid),
        String(p.gid),
        p.groups.join(' '),
        p.uidMap,
        p.gidMap,
        p.name,
        p.writeProbe ? 'yes' : 'no',
        boundIdentity,
      ];
      const remaining = left();
      probing = p.writeProbe;
      requireValid((await command(runner, 'sh', args, remaining)) === 'verified\n');
      return {
        namespace: p.namespace,
        mount: path,
        write: p.writeProbe ? ('verified' as const) : ('untested' as const),
      };
    }, left());
  } catch (error) {
    if (!probing && error instanceof TrueNasFailure) blocked(error.reason);
    if (error instanceof AccessBlocker) throw error;
    if (
      !connection &&
      error instanceof Error &&
      /^ACL verification failed: acl_(getfacl_missing|zfs_tools)$/.test(error.message)
    )
      blocked('local ACL tools missing; catalog Periphery requires a read-only TrueNAS connection');
    throw new Error(
      probing ? 'Access unverified; inspect possible probe residue' : 'Storage access unverified: ' + stage,
    );
  }
}

// Probe the direct child only. An unsuccessful findmnt, stat or directory read
// is never evidence of a stale mount. No writes, file creation or host helpers.
const childVisibility = String.raw`set -eu
export LC_ALL=C
p=$1
parent=$2
dataset=$3
owners=$4
[ "$(realpath -e -- "$parent")" = "$parent" ] && [ -x "$parent" ] || exit 1
[ ! -L "$p" ] || exit 1
if [ -d "$p" ]; then
  target=$(findmnt -rn -T "$p" -o TARGET)
  if [ "$target" = "$p" ]; then
    printf 'mounted\n'
    exit 0
  fi
  [ "$target" = "$parent" ] || exit 1
fi
# Confirm the actual mount table has one parent and no child or nested mount.
mid=$(findmnt -rn -M "$parent" -o ID)
[ "$(findmnt -rn -M "$parent" -o SOURCE,FSTYPE)" = "$dataset zfs" ] || exit 1
awk -v parent="$parent" -v child="$p" -v mid="$mid" '
  NF < 10 { bad=1 }
  $5==parent { n++; if ($1!=mid) bad=1 }
  $5==child || index($5,child "/")==1 { bad=1 }
  END { if (bad || n!=1) exit 1 }
' /proc/self/mountinfo
meta=$(stat -c '%d %i' -- "$parent")
if [ -d "$p" ]; then
  [ "$(realpath -e -- "$p")" = "$p" ] && [ -x "$p" ] || exit 1
  [ "$(findmnt -rn -T "$p" -o ID)" = "$mid" ] || exit 1
  [ "$(stat -c %d -- "$p")" = "$(stat -c %d -- "$parent")" ] || exit 1
  owner=$(stat -c %u -- "$p")
  case " $owners " in *" $owner "*) ;; *) exit 1;; esac
  mode=$(stat -c %a -- "$p")
  [ "$((0$mode & 022))" -eq 0 ] || exit 1
  acl=$(/usr/bin/perl -T -e '${localAcl}' -- "$p")
  [ "$acl" = clear ] || exit 1
  entries=$(find "$p" -mindepth 1 -maxdepth 1 -printf x -quit)
  [ -z "$entries" ] || exit 1
  kind=$(stat -c %i -- "$p")
else
  /usr/bin/perl -T -e 'use Errno qw(ENOENT); my @s = lstat($ARGV[0]); exit 1 if @s || $! != ENOENT;' -- "$p"
  kind=absent
fi
printf 'parent-only %s %s %s\n' "$meta" "$mid" "$kind"`;

async function observeChild(
  runner: CommandRunner,
  expected: ManagedTrueNasOperation['expected'],
  parent: string,
  name: string,
) {
  const args = [
    '-c',
    childVisibility,
    'sh',
    '/mnt/' + name,
    '/mnt/' + parent,
    parent,
    expected.owners.join(' '),
  ];
  const result = await within(() => runner('sh', args, { timeoutMs: expected.timeoutMs }), expected.timeoutMs);
  requireValid(result.code === 0 && result.stderr === '' && typeof result.stdout === 'string');
  if (result.stdout === 'mounted\n') return null;
  const match = /^parent-only ([1-9]\d*) ([1-9]\d*) ([1-9]\d*) (absent|[1-9]\d*)\n$/.exec(result.stdout);
  requireValid(match && match[0] === result.stdout);
  return { dev: match[1]!, inode: match[2]!, mid: match[3]!, proof: result.stdout };
}

function directlyMapped(map: string, id: number) {
  return map.split('\n').some((line) => {
    const [inside, outside, count] = line.split(' ').map(Number);
    return (
      inside !== undefined && count !== undefined && inside === outside && id >= inside && id - inside < count
    );
  });
}

// A missing child can only be classified after rechecking the parent in the
// actual namespace, and matching both host roots against the original evidence.
async function restartNeeded(
  read: TrueNasConnection,
  runner: CommandRunner,
  expected: ManagedTrueNasOperation['expected'],
  observed: ManagedTrueNasOperation['observed'],
  name: string,
  identities: ReadonlyMap<string, string>,
) {
  const parent = name.slice(0, name.lastIndexOf('/'));
  const first = await observeChild(runner, expected, parent, name);
  if (!first) return false;
  const parentIdentity = identities.get(parent);
  const session = sessions.get(read);
  requireValid(session && parentIdentity && identities.has(name));
  const parentOnly = new Map<string, string>();
  parentOnly.set(parent, parentIdentity);
  await checkAccess(
    runner,
    { ...expected, name: parent, writeProbe: false },
    observed,
    read,
    parentOnly,
    first,
  );
  const parentDataset = await session.query(parent);
  requireValid(parentDataset);
  const child = await managedLookup(session, parentDataset, name);
  requireValid(child);
  const a = await rootEvidence(session, parentDataset);
  const b = await rootEvidence(session, child);
  requireValid(
    JSON.stringify([parentDataset, a.identity, a.permissions]) === parentIdentity &&
      JSON.stringify([child, b.identity, b.permissions]) === identities.get(name) &&
      a.dev !== b.dev &&
      a.mountId !== b.mountId &&
      String(a.dev) === first.dev &&
      String(a.inode) === first.inode,
  );
  // The missing mount prevents a live child access check. Do not infer
  // effective access from elevated capabilities or an unknown ID mapping.
  const { uid, gid, mode } = b.permissions;
  if (
    !expected.owners.includes(uid) ||
    uid !== expected.uid ||
    !directlyMapped(expected.uidMap, uid) ||
    !directlyMapped(expected.gidMap, gid) ||
    (parseInt(mode, 8) & 0o322) !== 0o300
  )
    blocked('child ownership, mapping or mode cannot establish Periphery write and traversal rights');
  const last = await observeChild(runner, expected, parent, name);
  requireValid(last && first.proof === last.proof);
  return true;
}

export interface ManagedTrueNasOperation {
  authorization: ManagedAuthorization;
  runner: CommandRunner;
  expected: Omit<TrueNasAccess, 'name' | 'writeProbe'>;
  observed: Parameters<typeof verifyTrueNasAccess>[2];
  /** Called only for a verified missing target. Hold exclusion through completion
   * and durably record the pending operation before acknowledging it. */
  beforeCreate?: (name: string) => Promise<{ exclusive: boolean; pending: boolean }>;
}

type ManagedProfile = Omit<TrueNasProfile, 'completeVisibilityVerified' | 'allowCreate' | 'allowSetPerm'> &
  Partial<Pick<TrueNasProfile, 'completeVisibilityVerified' | 'allowCreate' | 'allowSetPerm'>>;

export type ManagedTrueNasResult = Omit<TrueNasResult, 'status' | 'peripheryAccess'> & {
  status: TrueNasResult['status'] | 'restart-required';
  outcome: 'created-accessible' | 'reused-accessible' | 'restart-required' | 'failed';
  peripheryAccess: 'verified' | 'unverified';
  /** Opaque host evidence for a caller-owned, protected checkpoint. Never grants authority. */
  confirmation?: string;
};

/** A trusted caller authorizes one exact request. Never expose a write handle or
 * persist runtime evidence in the profile. The caller owns durable recovery. */
export async function provisionTrueNasDataset(
  profile: ManagedProfile,
  apiKey: string,
  request: TrueNasRequest,
  operation: ManagedTrueNasOperation,
): Promise<ManagedTrueNasResult> {
  const p = snapshot(profile);
  const q = snapshot(request);
  requireValid(!('confirmation' in operation));
  const { runner, beforeCreate } = operation;
  const { authorization, expected, observed } = snapshot({
    authorization: operation.authorization,
    expected: operation.expected,
    observed: operation.observed,
  });
  requireValid(authorization && q.root && typeof runner === 'function');
  validateRequest(q, authorization, true);
  requireValid(
    Array.isArray(expected.owners) &&
      expected.owners.includes(q.root.uid) &&
      (parseInt(q.root.mode, 8) & 0o022) === 0 &&
      expected.namespace === 'periphery' &&
      observed.namespace === 'periphery' &&
      !('writeProbe' in expected) &&
      !('name' in expected),
  );
  for (const key of ['allowCreate', 'allowSetPerm', 'completeVisibilityVerified'] as const)
    if (key in p) requireValid(typeof p[key] === 'boolean');
  // Explicit policy denials still win. A legacy visibility assertion is never proof here.
  requireValid(!authorization.create || (p.allowCreate !== false && typeof beforeCreate === 'function'));
  requireValid(!authorization.initialize || p.allowSetPerm !== false);
  const connectionProfile = {
    ...p,
    completeVisibilityVerified: false,
    allowCreate: authorization.create,
    allowSetPerm: authorization.initialize,
  };
  validateProfile(connectionProfile, true);
  requireValid(p.roots.some((root) => q.name.startsWith(root + '/')));
  const identities = new Map<string, string>();
  let restart = false;
  let handle: TrueNasConnection;
  try {
    handle = await openConnection(connectionProfile, apiKey, true);
  } catch (error) {
    const path = '/mnt/' + q.name;
    return {
      name: q.name,
      status: 'failed',
      outcome: 'failed',
      stage: 'inspect',
      creation: 'not-submitted',
      permissions: 'not-submitted',
      peripheryAccess: 'unverified',
      workloadAccess: 'unverified',
      requiredMount: { source: path, destination: path, writable: true },
      differences: [safeReason(error, 'TrueNAS connection failed')],
    };
  }
  try {
    const result = await operate(handle, q, authorization, {
      pending: async () => {
        const receipt = await beforeCreate?.(q.name);
        return receipt?.exclusive === true && receipt.pending === true;
      },
      access: async (name, identity) => {
        if (identities.has(name) && identities.get(name) !== identity)
          blocked('dataset changed during provisioning');
        identities.set(name, identity);
        const read = await connectTrueNas(
          { ...connectionProfile, allowCreate: false, allowSetPerm: false },
          apiKey,
        );
        try {
          if (name === q.name && (await restartNeeded(read, runner, expected, observed, name, identities))) {
            restart = true;
            return;
          }
          await checkAccess(runner, { ...expected, name, writeProbe: false }, observed, read, identities);
        } catch (error) {
          if (error instanceof TrueNasFailure) blocked(error.reason);
          if (error instanceof AccessBlocker) throw error;
          blocked('Periphery mount, identity or access check failed for ' + name);
        } finally {
          read.close();
        }
      },
    });
    if (
      result.stage !== 'complete' ||
      (result.status !== 'created-and-verified' && result.status !== 'existing-compatible')
    ) {
      return { ...result, outcome: 'failed' };
    }
    // Host mount IDs survive a Komodo restart. Never persist container-local IDs,
    // credentials or RPC responses. Reconciliation always reruns every check.
    const confirmation = JSON.stringify([
      'managed-v1',
      p.endpoint,
      expected.server,
      expected.daemon,
      p.roots.find((root) => q.name.startsWith(root + '/')),
      q.name,
      ...identities.values(),
    ]);
    if (restart) return { ...result, status: 'restart-required', outcome: 'restart-required', confirmation };
    return {
      ...result,
      confirmation,
      peripheryAccess: 'verified',
      outcome: result.status === 'created-and-verified' ? 'created-accessible' : 'reused-accessible',
    };
  } finally {
    handle.close();
  }
}

/** Run the same host and Periphery checks without a write or checkpoint callback.
 * Supply a protected confirmation to reconcile a specific prior registration. */
export async function verifyManagedTrueNasDataset(
  profile: ManagedProfile,
  apiKey: string,
  request: TrueNasRequest,
  access: Pick<ManagedTrueNasOperation, 'runner' | 'expected' | 'observed'> & { confirmation?: string },
): Promise<ManagedTrueNasResult> {
  const { runner, expected, observed, confirmation } = access;
  const reconcile = 'confirmation' in access;
  if (reconcile) requireValid(typeof confirmation === 'string' && confirmation.length > 0);
  const result = await provisionTrueNasDataset(profile, apiKey, request, {
    runner,
    expected,
    observed,
    authorization: { reuse: true, create: false, initialize: false },
  });
  if (reconcile && result.outcome !== 'failed' && confirmation !== result.confirmation) {
    const { confirmation: _discard, ...failure } = result;
    return {
      ...failure,
      stage: 'verify',
      status: 'conflict',
      outcome: 'failed',
      peripheryAccess: 'unverified',
      differences: ['Previous registration does not match the current host dataset or server'],
    };
  }
  return result;
}

/** One explicitly approved direct child. Regular files must already exist. */
export interface ManagedTrueNasPath {
  child: string;
  kind: 'directory' | 'file';
  permissions: TrueNasPermissions;
  createDirectory: boolean;
}

export interface ManagedTrueNasPathOperation extends Pick<ManagedTrueNasOperation, 'runner' | 'expected' | 'observed'> {
  confirmation: string;
  /** Persist pending evidence and exclude other writers through job reconciliation. */
  beforeMutation: (path: string) => Promise<{ exclusive: boolean; pending: boolean }>;
}

export interface ManagedTrueNasPathResult {
  path: string;
  status: 'verified' | 'blocked' | 'unverified';
  stage: 'inspect' | 'create' | 'permissions' | 'job' | 'verify' | 'complete';
  creation: Mutation;
  permissions: Mutation;
  jobId?: number;
  differences?: string[];
}

/** Reconcile the registered mount before handling one child. Never open file contents. */
export async function ensureManagedTrueNasPath(
  profile: ManagedProfile,
  apiKey: string,
  request: TrueNasRequest,
  target: ManagedTrueNasPath,
  operation: ManagedTrueNasPathOperation,
): Promise<ManagedTrueNasPathResult> {
  const p = snapshot(profile);
  const q = snapshot(request);
  const t = snapshot(target);
  const { runner, beforeMutation, confirmation } = operation;
  const { expected, observed } = snapshot({ expected: operation.expected, observed: operation.observed });
  validateRequest(q);
  row(t, ['child', 'kind', 'permissions', 'createDirectory']);
  row(t.permissions, ['uid', 'gid', 'mode']);
  const { uid, gid, mode: wanted } = t.permissions;
  const directory = t.kind === 'directory';
  requireValid(
    typeof t.child === 'string' && /^[a-zA-Z0-9_.-]{1,255}$/.test(t.child) &&
    !['.', '..', '.zfs'].includes(t.child) &&
    (directory || t.kind === 'file') && typeof t.createDirectory === 'boolean' &&
    (directory || !t.createDirectory) && id(uid) && id(gid) && mode(wanted) &&
    (parseInt(wanted, 8) & 0o022) === 0 &&
    typeof confirmation === 'string' && confirmation.length > 0 && typeof beforeMutation === 'function',
  );
  const path = '/mnt/' + q.name + '/' + t.child;
  const result: ManagedTrueNasPathResult = {
    path, status: 'blocked', stage: 'inspect', creation: 'not-submitted', permissions: 'not-submitted',
  };
  let handle: TrueNasConnection | undefined;
  try {
    const verified = await verifyManagedTrueNasDataset(p, apiKey, q, { runner, expected, observed, confirmation });
    if (verified.outcome !== 'reused-accessible' || verified.confirmation !== confirmation) {
      if (verified.differences.length) result.differences = verified.differences;
      return result;
    }
    // Use only the freshly recomputed host evidence. Bind every subsequent
    // observation to the same dataset creation, mount, root inode and permissions.
    const evidence = parseStrictJson(verified.confirmation);
    requireValid(Array.isArray(evidence) && evidence[0] === 'managed-v1' && evidence[5] === q.name);
    const identity = evidence.at(-1);
    handle = await openConnection({
      ...p, completeVisibilityVerified: false, allowCreate: false, allowSetPerm: false,
    }, apiKey, true);
    // No dataset creation or root initialization grant. Child operations
    // have their own role and policy checks before the pending receipt.
    const s = acquire(handle, q.name);
    const inspect = async () => {
      const d = await s.query(q.name);
      requireValid(d);
      const root = await rootEvidence(s, d);
      requireValid(JSON.stringify([d, root.identity, root.permissions]) === identity);
      let stat: Row;
      try {
        stat = row(await s.call('filesystem.stat', [path]));
      } catch (error) {
        if (!(error instanceof MissingPath) || !t.createDirectory) throw error;
        await empty(s, d.mountpoint, t.child);
        return null;
      }
      const item = await pathEvidence(s, d, path, stat, directory ? 'DIRECTORY' : 'FILE');
      requireValid(item.dev === root.dev && item.mountId === root.mountId && item.inode !== root.inode);
      requireValid(item.permissions.uid === 0 || item.permissions.uid === uid);
      return item;
    };
    const matches = (current: TrueNasPermissions) =>
      current.uid === uid && current.gid === gid && current.mode === wanted;
    let item = await inspect();
    if (!item || !matches(item.permissions)) {
      check(p.allowSetPerm !== false, 'TrueNAS profile: permission changes disabled');
      check(p.approvedRoles.includes('FILESYSTEM_ATTRS_WRITE'), 'TrueNAS permissions: FILESYSTEM_ATTRS_WRITE required');
      if (!item) {
        check(p.allowCreate !== false, 'TrueNAS profile: directory creation disabled');
        check(p.approvedRoles.includes('FILESYSTEM_DATA_WRITE'), 'TrueNAS mkdir: FILESYSTEM_DATA_WRITE required');
      }
      const receipt = await beforeMutation(path);
      check(receipt?.exclusive === true && receipt.pending === true, 'Exclusive access and pending evidence required');
      check(JSON.stringify(await inspect()) === JSON.stringify(item), 'TrueNAS path changed before mutation');
      if (!item) {
        result.stage = 'create';
        const created = row(await s.call('filesystem.mkdir', [
          { path, options: { mode: '0700', raise_chmod_error: true } },
        ], () => { result.creation = 'unknown'; }));
        requireValid(created.path === path && created.realpath === path && created.type === 'DIRECTORY');
        item = await inspect();
        requireValid(item && item.permissions.uid === 0 && item.permissions.mode === '0700');
        result.creation = 'confirmed';
      }
      if (!matches(item.permissions)) {
        result.stage = 'permissions';
        const job = await s.call('filesystem.setperm', [{
          path, uid, gid, mode: wanted, options: { recursive: false, traverse: false, stripacl: false },
        }], () => { result.permissions = 'unknown'; });
        requireValid(id(job) && job > 0);
        await waitForJob(s, job, path, result);
        result.stage = 'verify';
        const after = await inspect();
        requireValid(after && after.identity === item.identity && matches(after.permissions));
      }
    }
    result.stage = 'complete';
    result.status = 'verified';
  } catch (error) {
    if (error instanceof TrueNasFailure) result.differences = [error.reason];
    else if (error instanceof Conflict && error.message) result.differences = [error.message];
    else if (error instanceof MissingPath) result.differences = ['TrueNAS child path missing'];
    if (result.creation !== 'not-submitted' || result.permissions !== 'not-submitted') result.status = 'unverified';
  } finally {
    handle?.close();
  }
  return result;
}
