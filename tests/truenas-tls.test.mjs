// Synthetic loopback TLS checks. No appliance address or real API key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:https';

test('native WebSocket rejects untrusted TLS, wrong DNS identity and HTTP redirects before login', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-tls-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
    ],
    { stdio: 'ignore' },
  );
  let attempts = 0;
  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) });
  server.on('upgrade', (req, socket) => {
    attempts++;
    socket.on('error', (error) => {
      if (error.code !== 'ECONNRESET') throw error;
    });
    socket.end(
      'HTTP/1.1 302 Found\r\nLocation: wss://localhost:' +
        server.address().port +
        '/redirect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
    );
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const run = async (host, trust) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    if (trust) env.NODE_EXTRA_CA_CERTS = cert;
    const endpoint = 'wss://' + host + ':' + server.address().port + '/api/v25.04.2';
    const script = `
      import {connectTrueNas} from './packages/core/dist/truenas.js';
      import assert from 'node:assert/strict';
      await assert.rejects(connectTrueNas({endpoint:${JSON.stringify(endpoint)},username:'fixture',uid:101,roots:['pool/apps'],
        timeoutMs:3000,approvedRoles:['DATASET_READ','FILESYSTEM_ATTRS_READ'],allowCreate:false,allowSetPerm:false,
        completeVisibilityVerified:false},'fixture'),/TrueNAS WebSocket handshake:/);
    `;
    await promisify(execFile)(
      process.execPath,
      ['--dns-result-order=ipv4first', '--input-type=module', '-e', script],
      { env, timeout: 7000 },
    );
  };
  await run('localhost', false);
  assert.equal(attempts, 0);
  await run('127.0.0.1', true);
  assert.equal(attempts, 0);
  await run('localhost', true);
  assert.equal(attempts, 1);
});
