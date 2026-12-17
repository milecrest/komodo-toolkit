import test from 'node:test';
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
  const saved = globalThis.WebSocket;
  const calls = [];
  let present = !!options.present,
    changed = present,
    closes = 0,
    statCount = 0;
  const native = (method, args) => {
    const [first] = args;
    const isParent = first === '/mnt/' + parent;
    const state = changed && !isParent ? root : { uid: 0, gid: 0, mode: '0700' };
    switch (method) {
      case 'auth.login_ex':
        return {
          response_type: 'SUCCESS',
          user_info: { pw_name: profile.username, pw_uid: profile.uid, privilege: { roles } },
        };
      case 'system.version':
        return options.release ?? 'TrueNAS-25.04.2.6';
      case 'pool.dataset.query': {
        const n = first[0][2];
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
      queueMicrotask(() => this.onopen?.());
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
    probe = args.at(-1);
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
