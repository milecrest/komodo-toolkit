import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('utility publication handles first release, reuse and registry failures without real Docker', t => {
  const dir = mkdtempSync(join(tmpdir(), 'utility-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const digest = n => 'sha256:' + n.repeat(64);
  const index = {
    digest: digest('c'),
    manifests: ['amd64', 'arm64'].map((architecture, i) => ({
      digest: digest(i ? 'b' : 'a'), platform: { os: 'linux', architecture },
    })),
  };
  writeFileSync(join(dir, 'docker'), `#!/bin/bash
set -eu
echo "$*" >> "$RUNNER_TEMP/calls"
case "$1 $2 $3" in
  "buildx imagetools inspect")
    case "$STATE" in
      bootstrap|existing|blocked|no_write)
        if [ ! -e "$RUNNER_TEMP/staged" ] || [ "$STATE" = blocked ]; then
          echo "ERROR: unexpected status from HEAD request to https://ghcr.io/v2/milecrest/infra-utility/manifests/\${4##*:}: 403 Forbidden" >&2
          echo denied >&2
          exit 1
        fi
        if [ "$STATE" = bootstrap ] && ! grep -q "imagetools create" "$RUNNER_TEMP/calls"; then echo "$4: not found" >&2; exit 1; fi ;;
      missing) echo "$4: not found" >&2; exit 1 ;;
      denied) echo "denied" >&2; exit 1 ;;
    esac
    echo "$INDEX" ;;
  "image inspect --format") echo "linux/\${5##*-}" ;;
  "image push --platform")
    if [ "$STATE" = no_write ]; then echo denied >&2; exit 1; fi
    touch "$RUNNER_TEMP/staged"
    if [ "$4" = linux/amd64 ]; then echo "tag: digest: ${digest('a')} size: 42"
    else echo "tag: digest: ${digest('b')} size: 42"; fi ;;
  "image load -i"|"image tag "*|"buildx imagetools create") ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const output = join(dir, 'out');
  const calls = join(dir, 'calls');
  function run(stage, state, exists = 'false') {
    rmSync(join(dir, 'staged'), { force: true });
    writeFileSync(output, '');
    writeFileSync(calls, '');
    const result = spawnSync('bash', ['scripts/publish-utility.sh', stage], {
      encoding: 'utf8',
      env: { ...process.env, PATH: dir + ':' + process.env.PATH, RUNNER_TEMP: dir,
        GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '2', GITHUB_OUTPUT: output, STATE: state, EXISTS: exists, INDEX: JSON.stringify(index) },
    });
    if (['denied', 'invalid', 'blocked', 'no_write'].includes(state)) assert.notEqual(result.status, 0);
    else assert.equal(result.status, 0, result.stderr);
    return readFileSync(output, 'utf8');
  }
  assert.equal(run('lookup', 'missing'), 'exists=false\n');
  assert.equal(run('lookup', 'denied'), '');
  assert.ok(run('release', 'present').includes('reference=ghcr.io/milecrest/infra-utility@' + index.digest));
  assert.equal(readFileSync(calls, 'utf8').match(/image push/g).length, 2);
  assert.match(readFileSync(calls, 'utf8'), /imagetools create/);
  assert.equal(run('lookup', 'present'), 'exists=true\n');
  assert.match(run('release', 'present', 'true'), /status=Reused/);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /push|create|load/);
  assert.equal(run('lookup', 'bootstrap'), 'exists=unknown\n');
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /image push/);
  assert.match(run('release', 'bootstrap', 'unknown'), /status=Published/);
  const first = readFileSync(calls, 'utf8');
  assert.match(first, /image push --platform linux\/amd64 .*:bootstrap-42-2-amd64/);
  assert.equal(first.match(/image push/g).length, 2);
  assert.match(first, /imagetools inspect[\s\S]*image push --platform linux\/arm64[\s\S]*imagetools create/);
  assert.match(run('release', 'existing', 'unknown'), /status=Reused/);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /arm64|imagetools create/);
  for (const state of ['blocked', 'no_write']) {
    assert.equal(run('release', state, 'unknown'), '');
    assert.doesNotMatch(readFileSync(calls, 'utf8'), /arm64|imagetools create/);
  }
  index.manifests.pop();
  assert.equal(run('release', 'invalid', 'true'), '');
});
