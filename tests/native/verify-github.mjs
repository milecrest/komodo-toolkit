// Repository-local live, read-only GitHub test against the toolkit's own reviewed checkout.
// Explicit credentials and exact revision required; no writes, logging of file content, or automatic clone.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolveGitHubBranch,readGitHubFileAtCommit,listGitHubFilesAtCommit,readApprovedFile,command} from '../../packages/core/dist/index.js';
import {localCommandRunner} from '../../packages/core/dist/local-command.js';
const repository=process.env.TOOLKIT_NATIVE_GITHUB_REPOSITORY;
const branch=process.env.TOOLKIT_NATIVE_GITHUB_BRANCH;
const commit=process.env.TOOLKIT_NATIVE_GITHUB_COMMIT;
const token=process.env.TOOLKIT_NATIVE_GITHUB_TOKEN;
if(!repository||!branch||!commit||!token||!/^[a-f0-9]{40}$/.test(commit))throw new Error('Explicit GitHub repository, branch, exact commit and read-only token required');
const run=localCommandRunner({maxOutputBytes:1048576});
const checkout=process.cwd();
// Only use an already reviewed local fixture checkout. Never execute downloaded data.
assert.equal((await command(run,'git',['--no-replace-objects','-C',checkout,'rev-parse','--verify',`${commit}^{commit}`],10000)).trim(),commit);
const directory='examples/minimal';
const path=directory+'/manifest.json';
const expected=await readApprovedFile(run,checkout,commit,path,10000);
const expectedList=(await command(run,'git',['--no-replace-objects','-C',checkout,'ls-tree','-r','--full-tree','--name-only',commit,'--',directory],10000)).trim().split('\n').sort();
const options={token,maxResponseBytes:1048576,timeoutMs:60000};
// A later push can legitimately move the branch; do not substitute its current SHA for the reviewed commit.
assert.match(await resolveGitHubBranch(repository,branch,options),/^[a-f0-9]{40}$/);
const received=await readGitHubFileAtCommit(repository,commit,path,options);
const digest=text=>createHash('sha256').update(text,'utf8').digest('hex');
assert.ok(digest(received)===digest(expected),'Remote fixture differs from reviewed local commit');
const listed=await listGitHubFilesAtCommit(repository,commit,directory,options);
assert.ok(JSON.stringify(listed)===JSON.stringify(expectedList),'Remote fixture listing differs from reviewed local commit');
console.log('Live GitHub branch resolution, exact-commit file bytes and complete fixture listing passed.');
