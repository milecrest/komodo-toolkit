import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import * as api from '../packages/core/dist/truenas.js';
import * as main from '../packages/core/dist/index.js';
const parent = 'pool/apps/managed',
  name = parent + '/demo',
  path = '/mnt/' + name;
const roles = ['DATASET_READ', 'FILESYSTEM_ATTRS_READ', 'DATASET_WRITE', 'FILESYSTEM_ATTRS_WRITE'];
const profile = {
  endpoint: 'wss://test.invalid/api/v25.04.2',
  username: 'fixture',
  uid: 101,
  roots: [parent],
  approvedRoles: roles,
  allowCreate: true,
  allowSetPerm: true,
  completeVisibilityVerified: true,
  timeoutMs: 3000,
};
const root = { uid: 99, gid: 44, mode: '0750' };
const req = {
  name,
  encrypted: false,
  root,
  compression: 'LZ4',
  compressionSource: 'LOCAL',
  quotaBytes: null,
  recordSize: '128K',
};
const auth = { create: true, reuse: true, initialize: true, exclusive: true, parentTraversalVerified: true };
const fake = 'synthetic-canary-value';
function dataset(n) {
  return {
    id: n,
    name: n,
    pool: 'pool',
    type: 'FILESYSTEM',
    encrypted: false,
    encryption_root: null,
    locked: false,
    mountpoint: '/mnt/' + n,
    readonly: { value: 'OFF' },
    acltype: { value: 'POSIX' },
    aclmode: { value: 'DISCARD' },
    casesensitivity: { value: 'SENSITIVE' },
    compression: { value: 'LZ4', source: 'LOCAL' },
    quota: { rawvalue: '0' },
    recordsize: { rawvalue: '131072' },
    creation: { rawvalue: '1760000000' },
  };
}
function fixture(t, options = {}) {
  const parent = options.parent ?? profile.roots[0];
  const path = '/mnt/' + parent + '/demo';
  const saved = globalThis.WebSocket;
  const calls = [];
  let present = !!options.present,
    changed = present,
    closes = 0,
    statCount = 0;
  const native = (method, args) => {
    const [first] = args;
    const isParent = first === '/mnt/' + parent;
    const state =
      changed && !isParent ? root : { uid: isParent ? (options.parentUid ?? 0) : 0, gid: 0, mode: '0700' };
    switch (method) {
      case 'auth.login_ex':
        return {
          response_type: 'SUCCESS',
          user_info: { pw_name: profile.username, pw_uid: profile.uid, privilege: { roles: options.loginRoles ?? roles } },
        };
      case 'system.version':
        return options.release ?? 'TrueNAS-25.04.2.6';
      case 'pool.dataset.query': {
        const n = first[0][2];
        if (first[0][1] === 'in') return n.filter((id) => id === parent || present).map(dataset);
        return n === parent || present ? [dataset(n)] : [];
      }
      case 'pool.dataset.create':
        present = true;
        return dataset(first.name);
      case 'filesystem.stat': {
        if (!isParent) statCount++;
        return {
          type: 'DIRECTORY',
          realpath: first,
          is_mountpoint: true,
          is_ctldir: false,
          acl: false,
          dev: isParent ? 2 : 3,
          mount_id: isParent ? 12 : 13,
          inode: 34,
          mode: 0o40000 + parseInt(state.mode, 8),
          uid: state.uid,
          gid: state.gid,
        };
      }
      case 'filesystem.statfs':
        return { source: first.slice(5), dest: first, fstype: 'zfs', fsid: 'fs1', flags: ['RW'] };
      case 'filesystem.getacl':
        return {
          path: first,
          uid: state.uid,
          gid: state.gid,
          trivial: true,
          acltype: 'POSIX1E',
          acl: ['USER_OBJ', 'GROUP_OBJ', 'OTHER'].map((tag, i) => {
            const n = Number(state.mode[i + 1]);
            return { tag, default: false, perms: { READ: !!(n & 4), WRITE: !!(n & 2), EXECUTE: !!(n & 1) } };
          }),
        };
      case 'filesystem.listdir':
        return [];
      case 'filesystem.mkdir':
        return { path: first.path, realpath: first.path, type: 'DIRECTORY' };
      case 'filesystem.setperm':
        return 42;
      case 'core.get_jobs':
        changed = true;
        return [{ id: 42, state: 'SUCCESS', error: null, method: 'filesystem.setperm', arguments: [{ path }] }];
    }
    throw Error('unexpected call');
  };
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = options.redirect ?? url;
      this.readyState = 1;
      if (options.transport) queueMicrotask(() => this.onerror?.(options.transport));
      else queueMicrotask(() => this.onopen?.());
    }
    close() {
      closes++;
    }
    send(text) {
      const { id, method, params } = JSON.parse(text);
      calls.push([method, method === 'auth.login_ex' ? null : params]);
      if (method === options.hang) return;
      if (method === options.drop) return queueMicrotask(() => this.onclose?.());
      if (method === options.throw) throw Error(fake);
      if (method === 'filesystem.stat' &&
          ((params[0] === path && !present && options.missingPath) || options.absent?.(params[0]))) {
        const error = {
          code: -32001,
          message: 'Method call error',
          data: { error: 2, errname: 'ENOENT', reason: '[ENOENT] Path ' + params[0] + ' not found' },
          ...options.missingPath,
        };
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id, error }) }));
        return;
      }
      const result = native(method, params);
      const reply = options.hook?.(method, result, params, statCount) ?? result;
      const msg =
        options.deny === method
          ? { error: { code: -32001, message: fake, data: { error: 13, errname: 'EACCES' } } }
          : { result: reply };
      const data = options.bad ?? JSON.stringify({ jsonrpc: '2.0', id, ...msg });
      queueMicrotask(() => this.onmessage?.({ data }));
    }
  };
  t.after(() => {
    globalThis.WebSocket = saved;
  });
  return {
    calls,
    closed: () => closes,
    mutations: () => calls.filter(([m]) => m === 'pool.dataset.create' || m === 'filesystem.setperm'),
    async open(p = {}) {
      const h = await api.connectTrueNas({ ...profile, ...p }, fake);
      t.after(() => h.close());
      return h;
    },
  };
}
test('optional subpath keeps existing Action exports unchanged', () => {
  assert.deepEqual(
    Object.keys(api).filter((k) => k in main),
    [],
  );
});
test('invalid profiles never send credentials', async (t) => {
  const f = fixture(t);
  for (const endpoint of [
    'ws://test.invalid/api/v25.04.2',
    'wss://test.invalid/api/current',
    'wss://test.invalid/api/v25.10.8',
    'wss://test.invalid/api/v25.10.4',
    'wss://test.invalid/api/v25.10.5?debug=1',
    'wss://user@test.invalid/api/v25.04.2',
    'wss://test.invalid/api/v25.04.2?x=1',
  ]) {
    await assert.rejects(f.open({ endpoint }));
  }
  await assert.rejects(f.open({ approvedRoles: ['FULL_ADMIN'] }));
  assert.equal(f.calls.length, 0);
});
for (const [title, opt] of Object.entries({
  redirect: { redirect: 'wss://another.invalid/api/v25.04.2' },
  timeout: { hang: 'auth.login_ex' },
  exception: { throw: 'auth.login_ex' },
  duplicate: { bad: '{"jsonrpc":"2.0","id":1,"id":1,"result":true}' },
  oversize: { bad: 'x'.repeat(524289) },
  wrongId: { bad: '{"jsonrpc":"2.0","id":7,"result":true}' },
  invalid: { bad: '{' },
  expired: { hook: (m) => (m === 'auth.login_ex' ? { response_type: 'EXPIRED' } : undefined) },
  wrongUser: {
    hook: (m, r) => {
      if (m === 'auth.login_ex') r.user_info.pw_name = 'other';
    },
  },
  wrongRoles: {
    hook: (m, r) => {
      if (m === 'auth.login_ex') r.user_info.privilege.roles = ['FULL_ADMIN'];
    },
  },
  version: { hook: (m) => (m === 'system.version' ? 'TrueNAS-25.10' : undefined) },
}))
  test('connection fails closed: ' + title, async (t) => {
    const f = fixture(t, opt);
    await assert.rejects(f.open({ timeoutMs: 80 }), (e) => !String(e).includes(fake));
    assert.equal(f.closed(), 1);
    if (opt.redirect) assert.equal(f.calls.length, 0);
  });
test('only descendants, known fields, typed values and authorized operations', async (t) => {
  const f = fixture(t),
    h = await f.open();
  for (const bad of [
    parent,
    parent + 'x/demo',
    parent + '/../foo',
    name + '@x',
    name + '#x',
    name + '//more',
    name + '/ix-apps',
    path,
  ])
    await assert.rejects(api.inspectTrueNasDataset(h, bad));
  for (const patch of [
    { mountpoint: path },
    { root: { ...root, uid: -1 } },
    { root: { ...root, mode: '4755' } },
    { quotaBytes: 1 },
    { compression: 'bad' },
    { encrypted: 1 },
  ])
    await assert.rejects(api.ensureTrueNasDataset(h, { ...req, ...patch }, auth));
  assert.equal(f.calls.length, 2);
  for (const flag of ['exclusive', 'parentTraversalVerified'])
    assert.equal((await api.ensureTrueNasDataset(h, req, { ...auth, [flag]: false })).status, 'failed');
  assert.equal(
    (await api.ensureTrueNasDataset(h, req, { ...auth, create: false, initialize: false })).status,
    'absent',
  );
  assert.equal(f.mutations().length, 0);
});
const newEndpoint = 'wss://test.invalid/api/v25.10.5';
function loginFixture(t, responseRoles) {
  return fixture(t, {
    release: 'TrueNAS-25.10.8',
    hook: (method, response) => {
      if (method === 'auth.login_ex') response.user_info.privilege.roles = responseRoles;
    },
  });
}

const observedRoles = ['FILESYSTEM_ATTRS_WRITE', 'FILESYSTEM_ATTRS_READ', 'DATASET_WRITE', 'DATASET_READ'];
for (const [format, value] of Object.entries({ array: observedRoles, set: { $set: observedRoles } }))
  test('25.10.8 accepts exact reordered login roles as ' + format, async (t) => {
    const f = loginFixture(t, value);
    const h = await f.open({ endpoint: newEndpoint });
    h.close();
    assert.deepEqual(
      f.calls.map(([method]) => method),
      ['auth.login_ex', 'system.version'],
    );
  });

const repeated = [...roles, roles[0]];
const withoutCreate = roles.filter((role) => role !== 'DATASET_WRITE');
const withoutSetPerm = roles.filter((role) => role !== 'FILESYSTEM_ATTRS_WRITE');
for (const [reason, value, approvedRoles = roles] of [
  ['missing roles', undefined],
  ['null roles', null],
  ['empty wrapper', {}],
  ['wrong wrapper', { set: roles }],
  ['extra wrapper field', { $set: roles, extra: false }],
  ['nested wrapper', { $set: { $set: roles } }],
  ['null set', { $set: null }],
  ['string set', { $set: roles.join(',') }],
  ['empty set', { $set: [] }],
  ['non-string member', { $set: [roles.slice(0, 1), ...roles.slice(1)] }],
  ['malformed name', { $set: [' DATASET_READ', ...roles.slice(1)] }],
  ['duplicate array', repeated, repeated],
  ['duplicate set', { $set: repeated }, repeated],
  ['unexpected extra role', { $set: [...roles, 'DATASET_DELETE'] }],
  ['unexpected replacement', { $set: [...roles.slice(0, 3), 'DATASET_DELETE'] }],
  ['administrator', { $set: [...roles, 'FULL_ADMIN'] }],
  ['missing approved role', { $set: withoutSetPerm }],
  ['missing create authority', { $set: withoutCreate }, withoutCreate],
  ['missing permission authority', { $set: withoutSetPerm }, withoutSetPerm],
])
  test('login rejects ' + reason + ' before further RPCs', async (t) => {
    const f = loginFixture(t, value);
    await assert.rejects(f.open({ endpoint: newEndpoint, approvedRoles }), /authentication/);
    assert.deepEqual(f.calls, [['auth.login_ex', null]]);
    assert.equal(f.closed(), 1);
  });

for (const [endpoint, release] of [
  [profile.endpoint, 'TrueNAS-25.10.8'],
  [newEndpoint, 'TrueNAS-25.04.2.6'],
  [newEndpoint, 'TrueNAS-25.10.7'],
  [newEndpoint, 'TrueNAS-25.10.8.1'],
]) {
  test('reject ' + release + ' at ' + endpoint + ' before storage access', async (t) => {
    const f = fixture(t, { release });
    await assert.rejects(f.open({ endpoint }), /version check failed/);
    assert.deepEqual(
      f.calls.map(([method]) => method),
      ['auth.login_ex', 'system.version'],
    );
    assert.equal(f.closed(), 1);
  });
}

for (const [endpoint, release] of [
  [profile.endpoint, 'TrueNAS-25.04.2.6'],
  [newEndpoint, 'TrueNAS-25.10.8'],
]) {
  test(release + ' snapshot inputs, create once, verify permissions and resume without writes', async (t) => {
    const f = fixture(t, { release });
    const roots = [parent],
      connection = f.open({ roots, endpoint });
    roots[0] = 'else/where';
    const h = await connection;
    assert.equal(await api.inspectTrueNasDataset(h, name), null);
    assert.equal((await api.verifyTrueNasDataset(h, req)).status, 'absent');
    const input = structuredClone(req),
      policy = { ...auth };
    const pending = api.ensureTrueNasDataset(h, input, policy);
    input.name = 'other/path';
    input.root.uid = 999;
    policy.create = false;
    await assert.rejects(api.inspectTrueNasDataset(h, name));
    const r = await pending;
    assert.equal(r.status, 'created-and-verified');
    assert.equal(r.jobId, 42);
    assert.equal(r.permissions, 'confirmed');
    assert.equal(r.creation, 'confirmed');
    assert.equal(r.peripheryAccess, 'unverified');
    assert.equal(r.workloadAccess, 'unverified');
    assert.equal(r.requiredMount.destination, path);
    const writes = f.mutations();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0][1], [
      {
        name,
        type: 'FILESYSTEM',
        create_ancestors: false,
        share_type: 'GENERIC',
        inherit_encryption: true,
        acltype: 'POSIX',
        aclmode: 'DISCARD',
        casesensitivity: 'SENSITIVE',
        compression: 'LZ4',
        quota: null,
        recordsize: '128K',
      },
    ]);
    assert.deepEqual(writes[1][1], [
      { path, ...root, options: { recursive: false, traverse: false, stripacl: false } },
    ]);
    h.close();
    await assert.rejects(api.inspectTrueNasDataset(h, name));
    const fresh = await f.open({ endpoint });
    assert.equal((await api.ensureTrueNasDataset(fresh, req, auth)).status, 'existing-compatible');
    assert.equal((await api.ensureTrueNasDataset(fresh, req, { ...auth, reuse: false })).status, 'conflict');
    const mismatch = { ...req, root: { ...root, mode: '0700' } };
    assert.deepEqual((await api.verifyTrueNasDataset(fresh, mismatch)).differences, ['mode']);
    assert.equal(
      (await api.verifyTrueNasDataset(fresh, { ...mismatch, existingModes: ['0750'] })).status,
      'existing-compatible',
    );
    assert.equal(f.mutations().length, 2);
  });
}
test('incomplete read visibility cannot establish absence', async (t) => {
  const f = fixture(t);
  const h = await f.open({ completeVisibilityVerified: false, allowCreate: false, allowSetPerm: false });
  await assert.rejects(api.inspectTrueNasDataset(h, name));
  assert.equal((await api.ensureTrueNasDataset(h, req, auth)).status, 'unverified');
  assert.equal(f.mutations().length, 0);
});
for (const [title, options, writes, status] of [
  [
    'wrong pool',
    {
      present: true,
      hook: (m, r) => {
        if (m === 'pool.dataset.query') r[0].pool = 'another';
      },
    },
    0,
    'unverified',
  ],
  ['parent missing', { hook: (m) => (m === 'pool.dataset.query' ? [] : undefined) }, 0, 'conflict'],
  ['collision', { hook: (m) => (m === 'filesystem.listdir' ? [{ name: 'demo' }] : undefined) }, 0, 'conflict'],
  [
    'default ACL',
    {
      hook: (m, r) => {
        if (m === 'filesystem.getacl') r.acl[0].default = true;
      },
    },
    0,
    'conflict',
  ],
  [
    'wrong source',
    {
      hook: (m, r) => {
        if (m === 'filesystem.statfs') r.source = 'pool/other';
      },
    },
    0,
    'conflict',
  ],
  ['denied create', { deny: 'pool.dataset.create' }, 1, 'unverified'],
  ['lost create', { drop: 'pool.dataset.create' }, 1, 'unverified'],
  ['invalid create reply', { hook: (m) => (m === 'pool.dataset.create' ? {} : undefined) }, 1, 'unverified'],
  [
    'replaced root',
    {
      hook: (m, r, p, n) => {
        if (m === 'filesystem.stat' && n === 2) r.dev = 999;
      },
    },
    1,
    'unverified',
  ],
  [
    'nonempty root',
    { hook: (m, r, p) => (m === 'filesystem.listdir' && p[0] === path ? [{}] : undefined) },
    1,
    'conflict',
  ],
  ['permission denied', { deny: 'filesystem.setperm' }, 2, 'unverified'],
  ['lost job', { drop: 'core.get_jobs' }, 2, 'unverified'],
  [
    'wrong job',
    {
      hook: (m, r) => {
        if (m === 'core.get_jobs') r[0].id = 9;
      },
    },
    2,
    'unverified',
  ],
  [
    'wrong target',
    {
      hook: (m, r) => {
        if (m === 'core.get_jobs') r[0].arguments[0].path = '/';
      },
    },
    2,
    'unverified',
  ],
  [
    'failed job',
    {
      hook: (m, r) => {
        if (m === 'core.get_jobs') r[0].state = 'FAILED';
      },
    },
    2,
    'failed',
  ],
  [
    'post-check mismatch',
    {
      hook: (m, r, p, n) => {
        if (m === 'filesystem.stat' && n === 3) r.uid = 11;
      },
    },
    2,
    'conflict',
  ],
])
  test(title, async (t) => {
    const f = fixture(t, options);
    const r = await api.ensureTrueNasDataset(await f.open(), req, auth);
    assert.equal(r.status, status);
    assert.equal(f.mutations().length, writes);
    assert.ok(!JSON.stringify(r).includes(fake));
    if (writes === 2) assert.equal(r.creation, 'confirmed');
    if (title === 'lost create' || title === 'denied create') assert.equal(r.creation, 'unknown');
    if (title === 'lost job' || title === 'permission denied') assert.equal(r.permissions, 'unknown');
  });
test('read-only checks compare property source, ownership, quota, encryption and locks', async (t) => {
  let patch = {};
  const f = fixture(t, {
    present: true,
    hook: (m, r) => {
      if (m === 'pool.dataset.query') Object.assign(r[0], patch);
    },
  });
  const h = await f.open();
  for (patch of [
    { locked: true, encrypted: true, key_loaded: false, encryption_root: name },
    { readonly: { value: 'ON' } },
    { quota: { rawvalue: '1073741824' } },
    { compression: { value: 'LZ4', source: 'INHERITED' } },
    { mountpoint: '/elsewhere' },
    { acltype: { value: 'NFSV4' } },
  ]) {
    assert.equal((await api.verifyTrueNasDataset(h, req)).status, 'conflict');
  }
  patch = {};
  const r = await api.verifyTrueNasDataset(h, { ...req, root: { ...root, uid: 1, gid: 2 } });
  assert.deepEqual(r.differences, ['uid', 'gid']);
  assert.equal(f.mutations().length, 0);
});
test('namespace evidence, read-only check, explicit probe, missing tools and mismatched mounts', async () => {
  const identity = { server: 'one', daemon: 'abc', namespace: 'periphery' };
  const options = {
    ...identity,
    name,
    uid: 21,
    gid: 30,
    groups: [30],
    owners: [0, 21],
    uidMap: '0 0 65536',
    gidMap: '0 0 65536',
    timeoutMs: 1000,
    writeProbe: false,
  };
  let source = name,
    probe;
  const runner = async (exe, args) => {
    if (exe === 'findmnt')
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ filesystems: [{ target: path, source, fstype: 'zfs' }] }),
      };
    if (args[1].includes('TOOLKIT_ACL_OK'))
      return { code: 0, stderr: '', stdout: 'TOOLKIT_ACL_OK=21:present\n' };
    probe = args[10];
    return { code: 0, stderr: '', stdout: 'verified\n' };
  };
  assert.equal((await api.verifyTrueNasAccess(runner, options, identity)).write, 'untested');
  assert.equal(probe, 'no');
  assert.equal(
    (await api.verifyTrueNasAccess(runner, { ...options, writeProbe: true }, identity)).write,
    'verified',
  );
  assert.equal(probe, 'yes');
  for (const key of ['server', 'daemon', 'namespace'])
    await assert.rejects(api.verifyTrueNasAccess(runner, options, { ...identity, [key]: 'wrong' }));
  source = parent;
  await assert.rejects(api.verifyTrueNasAccess(runner, options, identity));
  await assert.rejects(
    api.verifyTrueNasAccess(
      async () => {
        throw Error(fake);
      },
      options,
      identity,
    ),
    /Storage access unverified/,
  );
});

test('unavailable permissions block creation up front and mount-only creation needs no job', async (t) => {
  const f = fixture(t);
  const h = await f.open({ allowSetPerm: false });
  assert.equal((await api.ensureTrueNasDataset(h, req, auth)).status, 'failed');
  assert.equal(f.mutations().length, 0);
  const r = await api.ensureTrueNasDataset(h, { name, encrypted: false }, { ...auth, initialize: false });
  assert.equal(r.status, 'created-and-verified');
  assert.equal(r.permissions, 'not-submitted');
  assert.equal(f.mutations().length, 1);
});
test('existing mode alternatives cannot authorize a new root mode', async (t) => {
  const f = fixture(t);
  const r = await api.ensureTrueNasDataset(
    await f.open(),
    { ...req, existingModes: ['0700'] },
    { ...auth, initialize: false },
  );
  assert.equal(r.status, 'conflict');
  assert.ok(r.differences.includes('mode'));
  assert.equal(f.mutations().length, 1);
});
test('inherited encrypted dataset checks key root and compression source', async (t) => {
  const f = fixture(t, {
    hook: (m, r) => {
      for (const d of m === 'pool.dataset.query' ? r : m === 'pool.dataset.create' ? [r] : []) {
        Object.assign(d, { encrypted: true, key_loaded: true, encryption_root: 'pool/apps' });
        d.compression.source = 'INHERITED';
      }
    },
  });
  const h = await f.open();
  const request = { ...req, encrypted: true, encryptionRoot: 'pool/apps', compressionSource: 'INHERITED' };
  assert.equal((await api.ensureTrueNasDataset(h, request, auth)).status, 'created-and-verified');
  assert.equal('compression' in f.mutations()[0][1][0], false);
  assert.equal((await api.verifyTrueNasDataset(h, { ...request, encryptionRoot: 'pool' })).status, 'conflict');
});
test('interrupted initialization cannot be resumed as another permission job', async (t) => {
  const f = fixture(t, { drop: 'filesystem.setperm' });
  const r = await api.ensureTrueNasDataset(await f.open(), req, auth);
  assert.equal(r.creation, 'confirmed');
  assert.equal(r.permissions, 'unknown');
  const retry = await api.ensureTrueNasDataset(await f.open(), req, auth);
  assert.equal(retry.status, 'conflict');
  assert.equal(f.mutations().length, 2);
});
test('a pending permission job exhausts the operation deadline once', async (t) => {
  const f = fixture(t, { hang: 'core.get_jobs' });
  const r = await api.ensureTrueNasDataset(await f.open({ timeoutMs: 120 }), req, auth);
  assert.equal(r.status, 'unverified');
  assert.equal(r.jobId, 42);
  assert.equal(r.permissions, 'unknown');
  assert.equal(f.mutations().length, 2);
});

test('failed permission and ACL evidence cannot trigger a repair on an existing root', async (t) => {
  const f = fixture(t, { present: true, deny: 'filesystem.getacl' });
  const result = await api.ensureTrueNasDataset(await f.open(), req, auth);
  assert.equal(result.status, 'failed');
  assert.equal(f.mutations().length, 0);
});
test('a duplicate response or collision never grants permission to retry', async (t) => {
  const f = fixture(t, { hook: (m) => (m === 'pool.dataset.create' ? { id: name } : undefined) });
  const h = await f.open();
  const r = await api.ensureTrueNasDataset(h, req, auth);
  assert.equal(r.creation, 'unknown');
  await assert.rejects(api.ensureTrueNasDataset(h, req, auth));
  assert.equal(f.mutations().length, 1);
});
test('permission polling verifies delayed completion', async (t) => {
  let count = 0;
  const f = fixture(t, {
    hook: (m, r) => {
      if (m === 'core.get_jobs' && count++ === 0) r[0].state = 'RUNNING';
    },
  });
  const result = await api.ensureTrueNasDataset(await f.open(), req, auth);
  assert.equal(result.status, 'created-and-verified');
  assert.equal(count, 2);
  assert.equal(f.mutations().length, 2);
});

const catalogIdentity = { namespace: 'periphery', server: 'one', daemon: 'abc' };
const catalogAccess = {
  ...catalogIdentity,
  name,
  uid: 0,
  gid: 0,
  groups: [0, 568, 999],
  uidMap: '0 0 4294967295',
  gidMap: '0 0 4294967295',
  owners: [0, root.uid],
  timeoutMs: 3000,
  writeProbe: false,
};
const readOnly = { allowCreate: false, allowSetPerm: false };

function catalogRunner(datasetName = name, edit = () => {}, base = parent, parentUid = 0) {
  const child = base + '/demo';
  const calls = [];
  let walks = 0;
  const target = '/mnt/' + datasetName;
  const runner = async (exe, args) => {
    calls.push([exe, ...args]);
    const ok = (stdout) => ({ code: 0, stderr: '', stdout });
    if (exe === 'findmnt')
      return ok(JSON.stringify({ filesystems: [{ source: datasetName, target, fstype: 'zfs' }] }));
    assert.equal(exe, 'sh');
    assert.doesNotMatch(args[1], /getfacl|zfs get|docker|synthetic-canary/);
    if (args[1].includes('system.posix_acl_')) {
      const rows = args.slice(4).map((dir) => {
        if (dir === '/mnt/' + base)
          return dir + ' 2 34 ' + parentUid + ' 0 700 120 zfs ' + base + ' ' + dir + ' zfs';
        if (dir === '/mnt/' + child) return dir + ' 3 34 99 44 750 130 zfs ' + child + ' ' + dir + ' zfs';
        return dir + ' 1 1 0 0 755 42 overlayfs local';
      });
      edit(rows, ++walks);
      return ok(rows.join('\n') + '\n');
    }
    assert.match(args[1], /proc\/self\/gid_map/);
    assert.equal(args[6], '0 568 999');
    assert.equal(args[11], datasetName === base ? '2 34 ' + parentUid + ' 0 700 120' : '3 34 99 44 750 130');
    return ok('verified\n');
  };
  return { runner, calls };
}

test('catalog Periphery binds parent and child evidence to the actual namespace without local ZFS tools', async (t) => {
  const f = fixture(t, { present: true, release: 'TrueNAS-25.10.8' });
  const h = await f.open({ ...readOnly, endpoint: newEndpoint });
  for (const dataset of [parent, name]) {
    const { runner, calls } = catalogRunner(dataset);
    const result = await api.verifyTrueNasAccess(
      runner,
      { ...catalogAccess, name: dataset },
      catalogIdentity,
      h,
    );
    assert.equal(result.write, 'untested');
    assert.equal(calls.length, 4);
    assert.ok(!JSON.stringify(calls).includes(fake));
  }
  assert.deepEqual(
    f.calls.filter(([m]) => m === 'filesystem.getacl').map(([, a]) => a[0]),
    ['/mnt/' + parent, '/mnt/' + parent, path],
  );
  assert.equal(f.mutations().length, 0);
  await assert.rejects(api.inspectTrueNasDataset(h, parent));
});

for (const [reason, edit] of [
  [
    'identity mismatch',
    (rows) => {
      rows[5] = rows[5].replace(' 3 34 ', ' 2 34 ');
    },
  ],
  [
    'identity mismatch',
    (rows) => {
      rows[4] = rows[4].replace(' 2 34 ', ' 2 35 ');
    },
  ],
  [
    'source',
    (rows) => {
      rows[5] = rows[5].replace('zfs ' + name, 'zfs other/tree');
    },
  ],
  [
    'indistinguishable',
    (rows) => {
      rows[5] = rows[5].replace(' 130 ', ' 120 ');
    },
  ],
  [
    'changed',
    (rows, n) => {
      if (n === 2) rows[1] = rows[1].replace(' 42 ', ' 43 ');
    },
  ],
  ['local_acl_unavailable', (rows) => rows.splice(1, 5, 'blocked /mnt local_acl_unavailable')],
  ['extended_acl', (rows) => rows.splice(0, 6, 'blocked / extended_acl')],
  [
    'invalid directory metadata',
    (rows) => {
      rows[2] = rows[2].replace(' 755 ', ' 777 ');
    },
  ],
  ['incomplete', (rows) => rows.splice(2, 1)],
])
  test('catalog rejects ' + reason + ' before probing', async (t) => {
    const f = fixture(t, { present: true });
    const { runner, calls } = catalogRunner(name, edit);
    await assert.rejects(
      api.verifyTrueNasAccess(
        runner,
        { ...catalogAccess, writeProbe: true },
        catalogIdentity,
        await f.open(readOnly),
      ),
      new RegExp(reason),
    );
    assert.ok(!calls.some((c) => c[2]?.includes('mktemp')));
    assert.equal(f.mutations().length, 0);
  });

test('catalog does not fall back on default ancestor ACL, unavailable API, or unapproved connection', async (t) => {
  let deny = false;
  const f = fixture(t, {
    present: true,
    hook: (m, r, p) => {
      if (m === 'filesystem.getacl' && p[0] === '/mnt/' + parent) {
        if (deny) return {};
        r.acl[0].default = true;
      }
    },
  });
  const { runner } = catalogRunner();
  const check = (h) => api.verifyTrueNasAccess(runner, catalogAccess, catalogIdentity, h);
  await assert.rejects(check(await f.open()), /read-only/);
  await assert.rejects(check(await f.open({ ...readOnly, roots: [parent + '-other'] })), /approved roots/);
  const h = await f.open(readOnly);
  await assert.rejects(check(h), /default ACL/);
  deny = true;
  await assert.rejects(check(h), /root ACL/);
  h.close();
  await assert.rejects(check(h), /read-only/);
  assert.equal(f.mutations().length, 0);
});

test('catalog local ancestor reader checks real Linux default and access ACLs in the runner namespace', async (t) => {
  const f = fixture(t, { present: true });
  const { runner, calls } = catalogRunner();
  await api.verifyTrueNasAccess(runner, catalogAccess, catalogIdentity, await f.open(readOnly));
  const script = calls[1][2];
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-acl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = () => {
    const r = spawnSync('sh', ['-c', script, 'sh', String(process.getuid()), dir], {
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.match(read(), / local\n$/);
  for (const kind of ['default', 'access']) {
    const r = spawnSync(
      'python3',
      [
        '-c',
        `
import os,struct,sys
p,kind=sys.argv[1:]
entries=[(1,7,-1),(2,4,12345),(4,0,-1),(16,4,-1),(32,0,-1)]
value=struct.pack('<I',2)+b''.join(struct.pack('<HHi',*e) for e in entries)
os.setxattr(p,'system.posix_acl_'+kind,value)
`,
        dir,
        kind,
      ],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(), 'blocked ' + dir + ' extended_acl\n');
  }
});

test('catalog checks ordinary ancestor directories inside a mounted ZFS dataset', async (t) => {
  const nested = parent + '/sub/demo';
  const sub = '/mnt/' + parent + '/sub';
  let extended = false;
  const f = fixture(t, {
    present: true,
    hook: (method, r, args) => {
      if (args[0] !== sub) return;
      if (method === 'filesystem.stat')
        Object.assign(r, { dev: 2, mount_id: 12, inode: 50, is_mountpoint: false });
      if (method === 'filesystem.statfs') Object.assign(r, { dest: '/mnt/' + parent, source: parent });
      if (method === 'filesystem.getacl' && extended) r.trivial = false;
    },
  });
  const { runner } = catalogRunner(nested, (rows) => {
    rows[5] = sub + ' 2 50 99 44 750 120 zfs ' + parent + ' /mnt/' + parent + ' zfs';
    rows[6] = '/mnt/' + nested + ' 3 34 99 44 750 130 zfs ' + nested + ' /mnt/' + nested + ' zfs';
  });
  const h = await f.open(readOnly);
  const check = () => api.verifyTrueNasAccess(runner, { ...catalogAccess, name: nested }, catalogIdentity, h);
  assert.equal((await check()).mount, '/mnt/' + nested);
  extended = true;
  await assert.rejects(check(), /root ACL at .*\/sub/);
  assert.equal(f.mutations().length, 0);
});

test('catalog failure after a requested write reports possible residue and never retries', async (t) => {
  const f = fixture(t, { present: true });
  const { runner } = catalogRunner();
  let probes = 0;
  const interrupted = async (exe, args) => {
    if (args[1]?.includes('mktemp')) {
      probes++;
      assert.equal(args[10], 'yes');
      assert.match(args[1], /trap cleanup EXIT/);
      assert.match(args[1], /HUP INT TERM/);
      throw Error(fake);
    }
    return runner(exe, args);
  };
  await assert.rejects(
    api.verifyTrueNasAccess(
      interrupted,
      { ...catalogAccess, writeProbe: true },
      catalogIdentity,
      await f.open(readOnly),
    ),
    /inspect possible probe residue/,
  );
  assert.equal(probes, 1);
});

function managedFlow(t, options = {}) {
  const f = fixture(t, { release: 'TrueNAS-25.10.8', missingPath: {}, ...options });
  const base = options.parent ?? parent;
  const target = base + '/demo';
  const trusted = {
    endpoint: options.release === 'TrueNAS-25.04.2.6' ? profile.endpoint : newEndpoint,
    username: profile.username,
    uid: profile.uid,
    roots: [parent, 'pool/scratch/managed'],
    approvedRoles: options.loginRoles ?? roles,
    timeoutMs: 3000,
  };
  const { name: ignored, writeProbe: ignoredProbe, ...expected } = catalogAccess;
  const mounts = {
    parent: catalogRunner(base, undefined, base, options.parentUid),
    child: catalogRunner(target, undefined, base, options.parentUid),
  };
  let current;
  const checkpoints = [];
  const operation = {
    expected,
    observed: catalogIdentity,
    authorization: { reuse: true, create: true, initialize: true },
    runner: async (exe, args, opts) => {
      if (exe === 'docker') {
        assert.deepEqual(args, ['info', '--format', '{{.ID}}']);
        return { code: 0, stdout: 'abc\n', stderr: '' };
      }
      if (exe === 'sh' && args[1].includes('/proc/self/mountinfo')) {
        assert.equal(args[3], '/mnt/' + target);
        assert.equal(args[4], '/mnt/' + base);
        return options.visibility?.() ?? { code: 0, stderr: '', stdout: 'mounted\n' };
      }
      if (exe === 'findmnt') current = args.includes('/mnt/' + target) ? mounts.child : mounts.parent;
      return current.runner(exe, args, opts);
    },
    beforeCreate: async (target) => {
      checkpoints.push([target, f.mutations().length]);
      return { exclusive: true, pending: true };
    },
  };
  const run = (changes = {}, overrides = {}, request = { ...req, name: target }) =>
    api.provisionTrueNasDataset({ ...trusted, ...overrides }, fake, request, { ...operation, ...changes });
  const verify = (changes = {}) =>
    api.verifyManagedTrueNasDataset(
      trusted,
      fake,
      { ...req, name: target },
      { runner: operation.runner, expected, observed: catalogIdentity, ...changes },
    );
  return { f, run, verify, checkpoints, mounts, operation, trusted };
}

test('managed operation creates only the requested child and rechecks actual access on reuse', async (t) => {
  const { f, run, checkpoints, mounts } = managedFlow(t);
  const created = await run();
  assert.equal(created.status, 'created-and-verified');
  assert.equal(created.outcome, 'created-accessible');
  assert.equal(created.peripheryAccess, 'verified');
  assert.equal(created.workloadAccess, 'unverified');
  assert.equal(created.permissions, 'confirmed');
  assert.deepEqual(checkpoints, [[name, 0]]);
  assert.deepEqual(
    f.mutations().map(([m, [arg]]) => [m, arg.name ?? arg.path]),
    [
      ['pool.dataset.create', name],
      ['filesystem.setperm', path],
    ],
  );
  assert.equal((await run()).status, 'existing-compatible');
  assert.equal(f.mutations().length, 2);
  assert.equal(checkpoints.length, 1);
  assert.equal(mounts.child.calls.length, 8);
  assert.ok(!JSON.stringify(mounts).includes(fake));
  assert.equal(f.closed(), f.calls.filter(([m]) => m === 'auth.login_ex').length);
});

test('managed read-only operation checks absence without a checkpoint or write', async (t) => {
  const { f, run } = managedFlow(t);
  const result = await run({
    authorization: { reuse: true, create: false, initialize: false },
    beforeCreate: undefined,
  });
  assert.equal(result.status, 'absent');
  assert.equal(result.peripheryAccess, 'unverified');
  assert.equal(f.mutations().length, 0);
});

test('managed grants never override explicit denials or trusted boundaries', async (t) => {
  const { f, run, operation } = managedFlow(t);
  await assert.rejects(run({}, { allowCreate: false }));
  await assert.rejects(run({}, { allowSetPerm: false }));
  await assert.rejects(run({}, { roots: [parent + '-other'] }));
  await assert.rejects(run({ beforeCreate: undefined }));
  await assert.rejects(run({ authorization: { ...operation.authorization, create: false } }));
  await assert.rejects(run({ authorization: { ...operation.authorization, parentTraversalVerified: true } }));
  assert.equal(f.calls.length, 0);
});

for (const [label, options] of [
  [
    'hidden parent control',
    { hook: (m, r, a) => (m === 'pool.dataset.query' && a[0][0][1] === 'in' ? [] : undefined) },
  ],
  [
    'inconsistent child visibility',
    {
      hook: (m, r, a) =>
        m === 'pool.dataset.query' && a[0][0][1] === 'in' ? [...r, dataset(name)] : undefined,
    },
  ],
  [
    'wrong missing path',
    { missingPath: { data: { error: 2, errname: 'ENOENT', reason: '[ENOENT] Path /other not found' } } },
  ],
  ['existing filesystem object', { missingPath: null }],
  ['listing denied', { deny: 'filesystem.listdir' }],
  ['directory collision', { hook: (m) => (m === 'filesystem.listdir' ? [{ name: 'demo' }] : undefined) }],
  [
    'parent ACL',
    {
      hook: (m, r) => {
        if (m === 'filesystem.getacl') r.trivial = false;
      },
    },
  ],
  [
    'wrong owner',
    {
      hook: (m, r) => {
        if (m === 'filesystem.stat' || m === 'filesystem.getacl') r.uid = 77;
      },
    },
  ],
  [
    'read-only parent',
    {
      hook: (m, r) => {
        if (m === 'pool.dataset.query') r[0].readonly.value = 'ON';
      },
    },
  ],
])
  test('managed preflight stops before checkpoint on ' + label, async (t) => {
    const { run, f, checkpoints } = managedFlow(t, options);
    const result = await run({}, { completeVisibilityVerified: true });
    assert.ok(['failed', 'unverified', 'conflict'].includes(result.status));
    assert.equal(result.peripheryAccess, 'unverified');
    assert.deepEqual(checkpoints, []);
    assert.equal(f.mutations().length, 0);
  });

test('managed creation stops on unavailable traversal, missing exclusion or failed checkpoint', async (t) => {
  const { run, f, mounts } = managedFlow(t);
  const runner = mounts.parent.runner;
  mounts.parent.runner = async () => {
    throw Error(fake);
  };
  assert.equal((await run()).status, 'unverified');
  mounts.parent.runner = runner;
  for (const beforeCreate of [
    async () => ({ exclusive: false, pending: true }),
    async () => ({ exclusive: true, pending: false }),
    async () => {
      throw Error(fake);
    },
  ]) {
    const r = await run({ beforeCreate });
    assert.equal(r.status, 'unverified');
    assert.ok(!JSON.stringify(r).includes(fake));
  }
  assert.equal(f.mutations().length, 0);
});

test('changed mount after managed authorization blocks create', async (t) => {
  let changed = false;
  const { run, f } = managedFlow(t, {
    hook: (m, r) => {
      if (changed && m === 'filesystem.stat') r.mount_id = 79;
    },
  });
  const result = await run({
    beforeCreate: async () => {
      changed = true;
      return { exclusive: true, pending: true };
    },
  });
  assert.equal(result.status, 'unverified');
  assert.equal(f.mutations().length, 0);
});

test('unverified child access preserves confirmed writes for read-only recovery', async (t) => {
  const { run, f, mounts } = managedFlow(t);
  const runner = mounts.child.runner;
  mounts.child.runner = async () => {
    throw Error(fake);
  };
  const result = await run();
  assert.equal(result.status, 'unverified');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.confirmation, undefined);
  assert.equal(result.creation, 'confirmed');
  assert.equal(result.permissions, 'confirmed');
  assert.equal(result.peripheryAccess, 'unverified');
  mounts.child.runner = runner;
  const recovered = await run({ authorization: { reuse: true, create: false, initialize: false } });
  assert.equal(recovered.status, 'existing-compatible');
  assert.equal(recovered.peripheryAccess, 'verified');
  assert.equal(f.mutations().length, 2);
});

test('lost managed creation remains unknown and is never retried', async (t) => {
  const { run, f, checkpoints } = managedFlow(t, { drop: 'pool.dataset.create' });
  const result = await run();
  assert.equal(result.creation, 'unknown');
  assert.equal(result.status, 'unverified');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.confirmation, undefined);
  assert.equal(checkpoints.length, 1);
  assert.equal(f.mutations().length, 1);
});

test('managed operation checks the actual daemon and proposed owner before writing', async (t) => {
  const { run, operation, f, checkpoints } = managedFlow(t);
  await assert.rejects(run({ expected: { ...operation.expected, owners: [0] } }));
  const result = await run({ runner: async () => ({ code: 0, stdout: 'wrong\n', stderr: '' }) });
  assert.equal(result.status, 'unverified');
  assert.match(result.differences.join(' '), /daemon/);
  assert.deepEqual(checkpoints, []);
  assert.equal(f.mutations().length, 0);
});

test('managed operation without initialization permission never issues a permission job', async (t) => {
  const { run, f } = managedFlow(t);
  const result = await run({ authorization: { reuse: true, create: true, initialize: false } });
  assert.equal(result.creation, 'confirmed');
  assert.equal(result.status, 'conflict');
  assert.equal(result.permissions, 'not-submitted');
  assert.deepEqual(
    f.mutations().map(([method]) => method),
    ['pool.dataset.create'],
  );
});

const hiddenMount = (kind = 'absent') => ({
  code: 0,
  stderr: '',
  stdout: 'parent-only 2 34 120 ' + kind + '\n',
});

for (const [base, present, kind] of [
  [parent, false, 'absent'],
  ['pool/scratch/managed', true, '66'],
]) {
  test('registration reconciles confirmed storage on ' + base + ' without replaying mutations', async (t) => {
    let hidden = true;
    const { run, verify, f, operation, checkpoints } = managedFlow(t, {
      parent: base,
      parentUid: root.uid,
      present,
      visibility: () => (hidden ? hiddenMount(kind) : undefined),
    });
    operation.expected.uid = root.uid;
    const waiting = await run();
    assert.equal(waiting.status, 'restart-required');
    assert.equal(waiting.outcome, 'restart-required');
    assert.equal(waiting.stage, 'complete');
    assert.equal(waiting.creation, present ? 'not-submitted' : 'confirmed');
    assert.equal(waiting.permissions, present ? 'not-submitted' : 'confirmed');
    assert.equal(waiting.peripheryAccess, 'unverified');
    assert.equal(waiting.workloadAccess, 'unverified');
    const { confirmation } = waiting;
    assert.ok(confirmation && !confirmation.includes(fake));
    const mutations = f.mutations();
    assert.equal(mutations.length, present ? 0 : 2);
    assert.equal((await verify({ confirmation })).outcome, 'restart-required');
    hidden = false;
    const ready = await verify({ confirmation });
    assert.equal(ready.outcome, 'reused-accessible');
    assert.equal(ready.peripheryAccess, 'verified');
    assert.equal(ready.confirmation, confirmation);
    assert.deepEqual(f.mutations(), mutations);
    assert.equal(checkpoints.length, present ? 0 : 1);
  });
}

test('read-only verification cannot authorize a missing dataset or accept empty recovery evidence', async (t) => {
  const { verify, operation, f, checkpoints } = managedFlow(t);
  for (const confirmation of ['', undefined, null]) await assert.rejects(verify({ confirmation }));
  const result = await verify(operation);
  assert.equal(result.status, 'absent');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.confirmation, undefined);
  assert.deepEqual(checkpoints, []);
  assert.deepEqual(f.mutations(), []);
});

test('reconciliation rejects a compatible replacement even when Periphery can access it', async (t) => {
  let replaced = false;
  const { verify, f } = managedFlow(t, {
    present: true,
    hook: (m, r) => {
      if (replaced && m === 'pool.dataset.query')
        for (const d of r) if (d.name === name) d.creation.rawvalue = '1760000001';
    },
  });
  const { confirmation } = await verify();
  assert.ok(confirmation);
  replaced = true;
  const result = await verify({ confirmation });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.status, 'conflict');
  assert.equal(result.confirmation, undefined);
  assert.equal(result.peripheryAccess, 'unverified');
  assert.deepEqual(f.mutations(), []);
});

for (const [label, visibility] of [
  ['probe failure', () => ({ ...hiddenMount(), code: 1 })],
  ['unexpected diagnostic', () => ({ ...hiddenMount(), stderr: 'denied' })],
  ['truncated evidence', () => ({ ...hiddenMount(), stdout: 'parent-only 2 34' })],
  ['wrong parent mount', () => ({ ...hiddenMount(), stdout: 'parent-only 2 34 121 absent\n' })],
  ['wrong filesystem', () => ({ ...hiddenMount(), stdout: 'parent-only 4 34 120 absent\n' })],
  [
    'changing directory',
    (
      (n = 0) =>
      () =>
        hiddenMount(String(++n))
    )(),
  ],
])
  test('registration never recommends restart on ' + label, async (t) => {
    const { operation, run } = managedFlow(t, { present: true, visibility });
    operation.expected.uid = root.uid;
    const result = await run();
    assert.equal(result.outcome, 'failed');
    assert.equal(result.confirmation, undefined);
  });

test('missing visibility cannot mask uncertain permission initialization', async (t) => {
  const { operation, run, f } = managedFlow(t, { visibility: hiddenMount, drop: 'core.get_jobs' });
  operation.expected.uid = root.uid;
  const result = await run();
  assert.equal(result.permissions, 'unknown');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.confirmation, undefined);
  assert.equal(f.mutations().length, 2);
});

test('registration fails closed on an unproven child owner or a changed host mount', async (t) => {
  let change = false,
    arm = false;
  const { operation, run } = managedFlow(t, {
    present: true,
    visibility: () => {
      change = arm;
      return hiddenMount();
    },
    hook: (m, r, a) => {
      if (change && m === 'filesystem.stat' && a[0] === path) r.mount_id = 999;
    },
  });
  assert.equal((await run()).outcome, 'failed');
  operation.expected.uid = root.uid;
  arm = true;
  assert.equal((await run()).outcome, 'failed');
});

for (const [reason, options, expected] of [
  ['TLS trust', { transport: { error: { code: 'SELF_SIGNED_CERT_IN_CHAIN', message: fake } } }, /TLS certificate trust/],
  ['opaque transport', { transport: { message: fake } }, /WebSocket handshake: WebSocket transport error/],
  ['login timeout', { hang: 'auth.login_ex' }, /auth.login_ex: deadline exceeded/],
  ['send error', { throw: 'auth.login_ex' }, /auth.login_ex: WebSocket send failed/],
  ['invalid response', { bad: fake }, /invalid or unexpected RPC response/],
  ['expired key', { hook: () => ({ response_type: 'EXPIRED', detail: fake }) }, /credentials expired/],
  ['rejected key', { hook: () => ({ response_type: 'AUTH_ERR', detail: fake }) }, /credentials rejected/],
  ['unknown response', { hook: () => ({ response_type: fake }) }, /login did not succeed/],
  ['username', { hook: (_, r) => { r.user_info.pw_name = fake; } }, /username mismatch/],
  ['UID', { hook: (_, r) => { r.user_info.pw_uid = 102; } }, /UID mismatch/],
  ['extra role', { loginRoles: [...roles, 'UNKNOWN_ROLE'] }, /unapproved roles/],
  ['missing role', { loginRoles: withoutSetPerm }, /lacks approved roles/],
  ['version denied', { deny: 'system.version' }, /system.version: permission denied/],
  ['release', { release: fake }, /version check failed: appliance release/],
]) test('connection identifies ' + reason + ' without disclosing inputs', async (t) => {
  const f = fixture(t, options);
  await assert.rejects(f.open({ timeoutMs: options.hang ? 80 : 3000 }), error => {
    assert.match(error.message, expected);
    assert.doesNotMatch(error.message, /synthetic-canary-value|test\.invalid|fixture|UNKNOWN_ROLE/);
    assert.ok(!JSON.stringify(error).includes(fake));
    return true;
  });
  assert.equal(f.closed(), 1);
  assert.deepEqual(f.mutations(), []);
});

test('managed verification preserves a secondary connection failure', async (t) => {
  let logins = 0;
  const { verify, f } = managedFlow(t, { present: true, hook(method) {
    if (method === 'auth.login_ex' && ++logins === 2) return { response_type: 'AUTH_ERR', detail: fake };
  } });
  const result = await verify();
  assert.equal(result.outcome, 'failed');
  assert.match(result.differences.join(' '), /credentials rejected/);
  assert.ok(!JSON.stringify(result).includes(fake));
  assert.deepEqual(f.mutations(), []);
});

test('managed authentication failure returns a sanitized failure without submitting changes', async (t) => {
  const { run, f } = managedFlow(t, { deny: 'auth.login_ex' });
  const result = await run();
  assert.equal(result.outcome, 'failed');
  assert.equal(result.creation, 'not-submitted');
  assert.match(result.differences.join(' '), /auth.login_ex: permission denied/);
  assert.ok(!JSON.stringify(result).includes(fake));
  assert.deepEqual(f.mutations(), []);
});

async function managedPathFixture(t, options = {}) {
  const file = options.file ?? false;
  const child = file ? '.fixture.tmp' : 'data';
  const target = path + '/' + child;
  const permissions = { uid: 123, gid: 456, mode: file ? '0600' : '0750' };
  let current = { uid: 0, gid: 0, mode: file ? '0600' : '0700' };
  let missing = options.missing ?? false;
  let pending = 0;
  const { f, verify, operation, trusted } = managedFlow(t, {
    present: true,
    release: options.release ?? 'TrueNAS-25.10.8',
    loginRoles: options.mkdirRole ? [...roles, 'FILESYSTEM_DATA_WRITE'] : roles,
    absent: p => p === target && missing,
    hook(method, r, [p]) {
      if (method === 'filesystem.mkdir') missing = false;
      if (method === 'core.get_jobs') {
        r[0].arguments = [{ path: target }];
        if (options.failed) r[0].state = 'FAILED';
        else current = permissions;
      }
      if (p !== target) return;
      if (method === 'filesystem.stat') Object.assign(r, current, {
        type: file ? 'FILE' : 'DIRECTORY', nlink: 1, inode: 57, is_mountpoint: false,
        mode: (file ? 0o100000 : 0o40000) + parseInt(current.mode, 8),
        ...options.stat, ...(pending ? options.changed : {}),
      });
      if (method === 'filesystem.statfs') Object.assign(r, { source: name, dest: path });
      if (method === 'filesystem.getacl') {
        r.uid = current.uid;
        r.gid = current.gid;
        r.acl.forEach((entry, i) => {
          const bits = Number(current.mode[i + 1]);
          entry.perms = { READ: !!(bits & 4), WRITE: !!(bits & 2), EXECUTE: !!(bits & 1) };
        });
      }
    },
  });
  const { confirmation } = await verify();
  assert.ok(confirmation);
  const run = (changes = {}, overrides = {}, policy = {}) =>
    api.ensureManagedTrueNasPath({ ...trusted, ...policy }, fake, req, {
      kind: file ? 'file' : 'directory', child, permissions, createDirectory: !file, ...changes,
    }, {
      runner: operation.runner, expected: operation.expected, observed: operation.observed, confirmation,
      beforeMutation: async () => { pending++; return { exclusive: true, pending: true }; },
      ...overrides,
    });
  return { run, target, permissions, pending: () => pending,
    writes: () => f.calls.filter(([m]) => ['filesystem.mkdir', 'filesystem.setperm', 'pool.dataset.create'].includes(m)) };
}

for (const [label, options] of [
  ['existing root-owned directory', { release: 'TrueNAS-25.04.2.6' }],
  ['missing directory', { missing: true, mkdirRole: true }],
  ['existing regular file', { file: true }],
]) test('managed path verifies and reuses ' + label, async t => {
  const h = await managedPathFixture(t, options);
  const first = await h.run();
  assert.equal(first.status, 'verified');
  assert.equal(first.jobId, 42);
  assert.equal(first.creation, options.missing ? 'confirmed' : 'not-submitted');
  const again = await h.run();
  assert.equal(again.status, 'verified');
  assert.equal(again.permissions, 'not-submitted');
  assert.equal(h.pending(), 1);
  assert.deepEqual(h.writes(), [
    ...(options.missing ? [['filesystem.mkdir', [{ path: h.target, options: { mode: '0700', raise_chmod_error: true } }]]] : []),
    ['filesystem.setperm', [{ path: h.target, ...h.permissions, options: { recursive: false, traverse: false, stripacl: false } }]],
  ]);
});

test('managed paths reject unapproved requests and missing exclusion without writes', async t => {
  const h = await managedPathFixture(t);
  for (const child of ['', '.', '..', '.zfs', '/mnt/example', 'nested/data', '../sibling'])
    await assert.rejects(h.run({ child }));
  await assert.rejects(h.run({ recursive: true }));
  await assert.rejects(h.run({ kind: 'file', createDirectory: true }));
  await assert.rejects(h.run({ permissions: { ...h.permissions, mode: '0777' } }));
  assert.equal((await h.run({}, { confirmation: 'stale' })).status, 'blocked');
  const denied = await h.run({}, {}, { allowSetPerm: false });
  assert.equal(denied.status, 'blocked');
  assert.match(denied.differences.join(' '), /permission changes disabled/);
  assert.equal((await h.run({}, { beforeMutation: async () => ({ exclusive: false, pending: true }) })).status, 'blocked');
  assert.deepEqual(h.writes(), []);
});

for (const [label, options] of [
  ['missing creation role', { missing: true }],
  ['missing file', { missing: true, file: true }],
  ['symlink', { stat: { type: 'SYMLINK' } }],
  ['hard link', { file: true, stat: { nlink: 2 } }],
  ['nested mount', { stat: { is_mountpoint: true } }],
  ['extended ACL', { stat: { acl: true } }],
  ['replacement during authorization', { changed: { inode: 58 } }],
]) test('managed path refuses ' + label, async t => {
  const h = await managedPathFixture(t, options);
  assert.equal((await h.run()).status, 'blocked');
  assert.deepEqual(h.writes(), []);
});

test('a failed path permission job retains its ID and is never replayed', async t => {
  const h = await managedPathFixture(t, { failed: true });
  const result = await h.run();
  assert.equal(result.status, 'unverified');
  assert.equal(result.permissions, 'failed');
  assert.equal(result.jobId, 42);
  assert.equal(h.writes().length, 1);
});
