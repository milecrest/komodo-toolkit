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
      missing) echo "$4: not found" >&2; exit 1 ;;
      denied) echo "denied" >&2; exit 1 ;;
    esac
    echo "$INDEX" ;;
  "image inspect --format") echo "linux/\${5##*-}" ;;
  "image push --platform")
    if [ "$4" = linux/amd64 ]; then echo "tag: digest: ${digest('a')} size: 42"
    else echo "tag: digest: ${digest('b')} size: 42"; fi ;;
  "image load -i"|"image tag "*|"buildx imagetools create") ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const output = join(dir, 'out');
  const calls = join(dir, 'calls');
  function run(stage, state, exists = 'false') {
    writeFileSync(output, '');
    writeFileSync(calls, '');
    const result = spawnSync('bash', ['scripts/publish-utility.sh', stage], {
      encoding: 'utf8',
      env: { ...process.env, PATH: dir + ':' + process.env.PATH, RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output, STATE: state, EXISTS: exists, INDEX: JSON.stringify(index) },
    });
    if (state === 'denied' || state === 'invalid') assert.notEqual(result.status, 0);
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
  index.manifests.pop();
  assert.equal(run('release', 'invalid', 'true'), '');
});
