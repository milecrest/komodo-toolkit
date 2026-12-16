import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {assertTrustedCheckout,runApprovedShellScript} from '../packages/core/dist/index.js';
const run=localCommandRunner({maxOutputBytes:128000});
const inspect=async p=>({canonical:p,kind:'directory',uid:0,mode:0o755});
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'toolkit-index-'));
 const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'});
 try{
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('remote','add','origin','https://github.com/example/demo.git');
  await writeFile(join(dir,'script.sh'),'printf "%s" "$1"\n');git('add','.');git('commit','-qm','fixture');
  await fn(dir,git,git('rev-parse','HEAD').trim());
 }finally{await rm(dir,{recursive:true,force:true});}
}
const check=(dir,sha)=>assertTrustedCheckout(run,dir,sha,'https://github.com/example/demo.git',inspect,[0],3000);
test('trusted checkout rejects hidden dirty Git index entries without clearing flags or touching files',async()=>{
 await fixture(async(dir,git,sha)=>{
  await check(dir,sha);
  for(const flag of ['assume-unchanged','skip-worktree']){
   git('update-index',`--${flag}`,'script.sh');await writeFile(join(dir,'script.sh'),'printf "modified"\n');
   assert.equal(git('status','--porcelain=v1','--untracked-files=all'),'','fixture must reproduce hidden modification');
   const before=await readFile(join(dir,'.git/index'));
   await assert.rejects(check(dir,sha),/index entries|index flags/i);
   assert.deepEqual(await readFile(join(dir,'.git/index')),before);
   assert.equal(await readFile(join(dir,'script.sh'),'utf8'),'printf "modified"\n');
   git('update-index',`--no-${flag}`,'script.sh');await writeFile(join(dir,'script.sh'),'printf "%s" "$1"\n');
   await check(dir,sha);
  }
 });
});
test('trusted checkout status checks do not refresh the Git index on disk',async()=>{
 await fixture(async(dir,git,sha)=>{
  const before=await readFile(join(dir,'.git/index'));
  const past=new Date(Date.now()-60000);await utimes(join(dir,'script.sh'),past,past);
  await check(dir,sha);
  assert.deepEqual(await readFile(join(dir,'.git/index')),before);
 });
});
test('approved script uses originally selected literal arguments and rejects invalid input before any Git command',async()=>{
 await fixture(async(dir,git,sha)=>{
  const args=['original literal; not shell'];let calls=0;
  const runner=async(executable,argv,options)=>{if(++calls===1)args[0]='changed by caller';return run(executable,argv,options);};
  assert.equal(await runApprovedShellScript(runner,dir,sha,'script.sh',args,3000),'original literal; not shell');
  for(const invalid of [[null],['bad\0value'],Array(1)]){
   await assert.rejects(runApprovedShellScript(async()=>assert.fail('invalid script arguments must not invoke Git'),dir,sha,'script.sh',invalid,3000),/Invalid approved script arguments/);
  }
 });
});
