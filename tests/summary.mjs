import { tap } from 'node:test/reporters';
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';

const short = value => String(value).replace(/\s+/g, ' ').trim().slice(0, 350);

// Keep the full TAP diagnostics and collect only the failures for copying.
export default async function* report(source) {
  const failures = [];
  let totals;
  async function* observe() {
    for await (const event of source) {
      if (event.type === 'test:summary' && !event.data.file) totals = event.data;
      const { name, file, line, column, details, todo, skip } = event.data;
      if (event.type === 'test:fail' && !todo && !skip) {
        const error = details?.error;
        const location = file ? [relative(process.cwd(), file), line, column].filter(Boolean).join(':') : 'unknown file';
        const frames = (error?.cause?.stack ?? error?.stack ?? '').split('\n')
          .filter(line => /^\s+at /.test(line) && line.includes(process.cwd() + '/'))
          .slice(0, 4).map(line => '  ' + short(line.replace('file://' + process.cwd() + '/', '')));
        failures.push(short(location) + ' — ' + short(name) + '\n  ' +
          short(error?.cause?.message ?? error?.message ?? 'Test failed') + frames.map(frame => '\n' + frame).join(''));
      }
      yield event;
    }
  }
  yield* tap(observe());
  const counts = totals?.counts;
  const summary = [
    'Toolkit test summary — ' + (totals ? (totals.success ? 'PASS' : 'FAIL') : 'incomplete'),
    ...(counts ? [
      counts.tests + ' total, ' + counts.passed + ' passed, ' + counts.failed + ' failed, ' +
      counts.cancelled + ' cancelled, ' + counts.skipped + ' skipped, ' + counts.todo + ' todo',
      'Duration ' + (totals.duration_ms / 1000).toFixed(2) + 's'
    ] : []),
    ...failures
  ].join('\n');
  yield summary.replace(/^/gm, '# ') + '\n';
  if (process.env.TOOLKIT_TEST_REPORT) {
    appendFileSync(process.env.TOOLKIT_TEST_REPORT, summary + '\n');
  } else if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Toolkit tests\n\n' + summary.replace(/^/gm, '    ') + '\n');
  }
}
