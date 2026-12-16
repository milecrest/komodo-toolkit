import {gitFixtureRunner} from './git-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,stat,rm,mkdir,readdir,symlink} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import * as k from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const run=localCommandRunner({maxOutputBytes:1048576});
const ok=stdout=>({code:0,stdout,stderr:''});
const oid='1'.repeat(24),server='2'.repeat(24),image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);

test('Git metadata rejects real Git inline worktree and BOM-prefixed include syntax before Git is run',async()=>{
 const run=gitFixtureRunner;
 const dir=await mkdtemp(join(homedir(),'toolkit-git18-'));try{
  await k.command(run,'git',['init','--quiet',dir],5000);
  const config=join(dir,'.git/config'),original=await readFile(config,'utf8');
  const opts={checkout:dir,owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,maxEntries:1000,timeoutMs:5000};
  const track=(exe,args,o)=>{assert.notEqual(exe,'git','Metadata inspection must not invoke Git');return run(exe,args,o);};
  for(const [text,key] of [['[core] worktree = /outside\n','core.worktree'],['\ufeff[include]\n path = /outside\n','include.path']]){
   await writeFile(config,text);
   // Independently prove the syntax is recognized by actual Git without following includes.
   assert.equal((await k.command(run,'git',['config','--file',config,'--no-includes','--get',key],5000)).trim(),'/outside');
   await assert.rejects(k.validateGitMetadata(track,opts));
  }
  await writeFile(config,original+'\n[remote "fixture"] # ordinary comment\n url = https://github.com/example/fixture.git\n');
  await k.validateGitMetadata(track,opts);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('GitHub body transport and cancellation failures never expose arbitrary errors or discard HTTP status',async()=>{
 const options={token:'synthetic-token',timeoutMs:1000,maxResponseBytes:10000};
 const broken=new ReadableStream({start(c){c.error(new Error('synthetic-private-stream-error'));}});
 await assert.rejects(k.resolveGitHubBranch('example/fixture','main',{...options,fetch:async()=>new Response(broken)}),e=>e.message==='GitHub response stream failed');
 const cancelled=new ReadableStream({cancel(){throw new Error('synthetic-private-cancel-error');}});
 await assert.rejects(k.resolveGitHubBranch('example/fixture','main',{...options,fetch:async()=>new Response(cancelled,{status:403})}),e=>e.message==='GitHub request failed (HTTP 403)');
 await assert.rejects(k.resolveGitHubBranch('example/fixture','main',{...options,fetch:async()=>new Response(new Uint8Array([255]))}),/not UTF-8/);
});

test('Compose minimum version does not coerce malformed input or call host tools',async()=>{
 let calls=0;const probe=async()=>{calls++;return ok('5.6.1');};
 for(const minimumVersion of [['2.0.0'],{toString(){throw Error('unexpected conversion');}},null,2])await assert.rejects(k.chooseCompatibleCompose(probe,{mode:'auto',minimumVersion,timeoutMs:1000}),/Invalid Compose version/);
 assert.equal(calls,0);
});

test('native pull rejects conflicting server IDs before requesting mutation',async()=>{
 let pulls=0;const client={async read(type){if(type==='GetDeployment')return {_id:{$oid:oid},name:'fixture',config:{server_id:server,swarm_id:'',image:{type:'Image',params:{image}},image_registry_account:'fixture'}};if(type==='GetServer')return {_id:{$oid:server},id:oid,name:'fixture',config:{enabled:true,address:'fixture'}};throw Error('Unexpected native read');},async execute(){pulls++;throw Error('Unexpected pull');}};
 await assert.rejects(k.pullDeploymentImageVerified(client,async()=>ok('daemon'),{deployment:{id:oid},serverId:server,image,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000}),/Server identity mismatch/);assert.equal(pulls,0);
});


test('utility staging detects aggregate archive size against an inherited file limit before Docker run',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-stage18-'));try{
  const bin=join(dir,'bin'),scratch=join(dir,'scratch');await mkdir(bin);await mkdir(scratch);
  await writeFile(join(dir,'a'),'a'.repeat(40000));await writeFile(join(dir,'b'),'b'.repeat(40000));
  const ran=join(dir,'ran');await writeFile(join(bin,'docker'),`#!/bin/sh
if [ "$1" = run ]; then touch '${ran}'; fi
exit 1
`,{mode:0o700});
  const limited=(exe,args,o)=>run('env',[`PATH=${bin}:/usr/bin:/bin`,`TMPDIR=${scratch}`,'sh','-c','ulimit -f 128; exec "$@"','sh',exe,...args],o);
  await assert.rejects(k.runUtilityWithFiles(limited,{image,files:[{source:join(dir,'a'),destination:'a'},{source:join(dir,'b'),destination:'b'}],argv:['true'],owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,maxBytes:100000,timeoutMs:5000}),/inherited runner file-size limit/);
  assert.deepEqual(await readdir(scratch),[]);assert.ok(!(await readdir(dir)).includes('ran'));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('Git metadata accepts ordinary headers and rejects includes across installed awk implementations', async t => {
  const dir = await mkdtemp(join(homedir(), 'toolkit-awk-'));
  const opts = {checkout:dir, owners:[0,process.getuid(),(await stat(homedir())).uid],
    trustedAcl:true, maxEntries:1000, timeoutMs:5000};
  try {
    await k.command(gitFixtureRunner, 'git', ['init','--quiet',dir], 5000);
    const config = join(dir,'.git/config');
    const original = await readFile(config,'utf8');
    for (const awk of ['mawk','gawk']) {
      const found = await gitFixtureRunner('sh',['-c','command -v "$1"','sh',awk],{timeoutMs:5000});
      if (found.code !== 0) continue;
      await t.test(awk, async () => {
        const bin = join(dir,awk);
        await mkdir(bin);
        await symlink(found.stdout.trim(),join(bin,'awk'));
        const runner = (exe,args,options) => gitFixtureRunner('env',['PATH='+bin+':'+process.env.PATH,exe,...args],options);
        await writeFile(config,original+'\n[remote "origin"] # comment\n url = example\n');
        await k.validateGitMetadata(runner,opts);
        await writeFile(config,original+'\n[includeIf "gitdir:foo"]\n path = /outside\n');
        await assert.rejects(k.validateGitMetadata(runner,opts));
      });
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
});
