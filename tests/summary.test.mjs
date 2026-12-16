import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('failure summary preserves exit status and reports only failed tests in both destinations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-report-'));
  try {
    const fixture = join(dir, 'sample.mjs');
    const summary = join(dir, 'summary');
    writeFileSync(fixture, `import test from 'node:test';
test('first', () => { throw Error('missing file'); });
test.todo('pending');
test('second', () => { throw Error('wrong version'); });
`);
    const env = {...process.env, GITHUB_STEP_SUMMARY: summary};
    delete env.NODE_TEST_CONTEXT;
    delete env.TOOLKIT_TEST_REPORT;
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=./tests/summary.mjs', fixture],
      {env, encoding:'utf8', timeout:10000});
    assert.equal(result.status, 1, result.stderr);
    const end = result.stdout.slice(result.stdout.lastIndexOf('# Toolkit test summary'));
    for (const text of [end, readFileSync(summary,'utf8')]) {
      assert.match(text, /Toolkit test summary — FAIL.*3 total, 0 passed, 2 failed, 0 cancelled, 0 skipped, 1 todo.*sample\.mjs:2:1 — first.*missing file.*sample\.mjs:4:1 — second.*wrong version/s);
      assert.doesNotMatch(text, /pending/);
    }
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
