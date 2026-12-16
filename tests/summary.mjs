import { tap } from 'node:test/reporters';
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';

const short = value => String(value).replace(/\s+/g, ' ').trim().slice(0, 350);

// Keep the full TAP diagnostics and collect only the failures for copying.
export default async function* report(source) {
  const failures = [];
  async function* observe() {
    for await (const event of source) {
      const { name, file, line, column, details, todo, skip } = event.data;
      if (event.type === 'test:fail' && !todo && !skip) {
        const error = details?.error;
        const location = file ? [relative(process.cwd(), file), line, column].filter(Boolean).join(':') : 'unknown file';
        failures.push(short(location) + ' — ' + short(name) + '\n  ' +
          short(error?.cause?.message ?? error?.message ?? 'Test failed'));
      }
      yield event;
    }
  }
  yield* tap(observe());
  const summary = ['Test failures: ' + failures.length, ...failures].join('\n');
  yield summary.replace(/^/gm, '# ') + '\n';
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Toolkit tests\n\n' + summary.replace(/^/gm, '    ') + '\n');
  }
}
