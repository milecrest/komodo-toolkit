import { localCommandRunner } from '../packages/core/dist/local-command.js';

const run = localCommandRunner({maxOutputBytes:1048576});

// Hosted runners can export GIT_* variables. Give the disposable repository
// a predictable environment without changing the production trust policy.
export function gitFixtureRunner(exe, args, options) {
  return run('env', ['-i', 'PATH=' + process.env.PATH, 'HOME=' + process.env.HOME,
    'LC_ALL=C', exe, ...args], options);
}
