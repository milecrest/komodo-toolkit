import test from 'node:test';
import assert from 'node:assert/strict';
import {redact,redactDiagnostic,diagnosticText} from '../packages/core/dist/index.js';

test('enhanced diagnostics redact scheme-less credential-bearing Git remotes',()=>{
 const fixtures=[
  'operator:synthetic-one@example.invalid:team/repo.git',
  '  operator:synthetic-two@example.invalid:team/repo.git',
  'ERROR=remote HAVE="operator:synthetic-three@example.invalid:team/repo.git" EXPECT="git@example.invalid:team/repo.git"',
  'REMOTE="operator:synthetic-four@example.invalid:team/repo.git"',
  'remote=operator:synthetic-five@example.invalid:team/repo.git',
  'HAVE="operator:synthetic-six:extra@example.invalid:team/repo.git"',
  'REMOTE="https://operator:synthetic-seven@example.invalid/team/repo.git"',
 ];
 for(const raw of fixtures){
  const result=redactDiagnostic(raw);
  assert.ok(!result.includes('synthetic-'),result);
  assert.ok(result.includes('example.invalid'),result);
 }
 assert.ok(!diagnosticText(fixtures[0],20).includes('synthetic'));
 assert.equal(redact(fixtures[0]),fixtures[0]);
});

test('enhanced remote diagnostics preserve ordinary SSH remotes and unrelated text',()=>{
 const benign=[
  'git@example.invalid:team/repo.git',
  'HAVE="git@example.invalid:team/repo.git" EXPECT="git@example.invalid:team/other.git"',
  'REMOTE="ssh://git@example.invalid/team/repo.git"',
  'owner@example.invalid',
  'note: operator@example.invalid',
  'STATUS=ready\nremote=git@example.invalid:team/repo.git',
 ];
 for(const raw of benign)assert.equal(redactDiagnostic(raw),raw);
});

import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {assertTrustedCheckout} from '../packages/core/dist/index.js';

test('trusted checkout checks effective Git origin as well as stored remote without modifying checkout',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-remote29-'));
 const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
 const run=localCommandRunner({maxOutputBytes:128000});
 const inspect=async p=>({canonical:p,kind:'directory',uid:0,mode:0o755});
 const remote='https://github.com/example/demo.git';
 try{
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('remote','add','origin',remote);
  await writeFile(join(dir,'a'),'a');git('add','.');git('commit','-qm','fixture');const sha=git('rev-parse','HEAD');
  const check=()=>assertTrustedCheckout(run,dir,sha,remote,inspect,[0],3000);
  await check();
  git('config','url.https://example.invalid/other/.insteadOf','https://github.com/example/');
  assert.equal(git('config','--local','--get-all','remote.origin.url'),remote);
  assert.equal(git('remote','get-url','origin'),'https://example.invalid/other/demo.git');
  const config=await readFile(join(dir,'.git/config'));const index=await readFile(join(dir,'.git/index'));
  await assert.rejects(check(),/remote|GitHub/i);
  assert.deepEqual(await readFile(join(dir,'.git/config')),config);assert.deepEqual(await readFile(join(dir,'.git/index')),index);
  git('config','--unset','url.https://example.invalid/other/.insteadOf');
  git('config','url.git@github.com:.insteadOf','https://github.com/');
  assert.equal(git('remote','get-url','origin'),'git@github.com:example/demo.git');await check();
 }finally{await rm(dir,{recursive:true,force:true});}
});
