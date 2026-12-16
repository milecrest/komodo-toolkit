import test from 'node:test';
import assert from 'node:assert/strict';
import {awaitUpdate,awaitUpdateOutcome,verifyProtectedPathAcl} from '../packages/core/dist/index.js';
import {mkdtemp,writeFile,mkdir,chmod,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {spawnSync} from 'node:child_process';
const id='a'.repeat(24), other='b'.repeat(24);
const update=(status,success,extra={})=>({_id:{$oid:id},status,success,...extra});
test('structured polling verifies completed success and failure, and preserves historical throw',async()=>{
 let reads=0;const client={read:async(type,params)=>{reads++;assert.equal(type,'GetUpdate');assert.deepEqual(params,{id});return update('Complete',false,{logs:[{success:true,stdout:'irrelevant'},{success:false,stage:'fixture',stderr:'password=synthetic-password'},{success:false,stage:'stdout',stdout:'failed detail'}]});}};
 const got=await awaitUpdateOutcome(client,update('InProgress',false),1000,1);assert.equal(got.status,'failed');assert.match(got.diagnostic,/fixture/);assert.match(got.diagnostic,/failed detail/);assert.doesNotMatch(got.diagnostic,/synthetic-password|irrelevant/);assert.equal(reads,1);
 await assert.rejects(awaitUpdate(client,update('Complete',false),1000,1),/Komodo operation failed/);assert.equal(reads,1);
 const done=update('Complete',true);assert.deepEqual(await awaitUpdateOutcome(client,done,1000,1),{status:'succeeded',update:done});assert.equal(reads,1);
});
test('structured polling does not certify unknown completion or leak invalid response logs',async()=>{
 for(const final of [update('Complete',false,{_id:{$oid:other}}),update('Complete',undefined),update('Complete','false'),update('Bogus',false),{status:500,result:{error:'secret=synthetic'}}]){
  const result=await awaitUpdateOutcome({read:async()=>final},update('Queued',false),1000,1);assert.equal(result.status,'unknown');assert.doesNotMatch(result.diagnostic,/synthetic/);
 }
 const stalled=await awaitUpdateOutcome({read:async()=>new Promise(()=>{})},update('InProgress',false),20,1);assert.equal(stalled.status,'unknown');
 const aborted=new AbortController();aborted.abort();assert.equal((await awaitUpdateOutcome({read:async()=>{throw Error('unexpected');}},update('Complete',true),1000,1,aborted.signal)).status,'unknown');
 assert.equal((await awaitUpdateOutcome({read:async()=>{throw Error('unexpected');}},{status:'Complete',success:false},1000,1)).status,'unknown');
});
test('filesystem-aware ACL evidence validates caller policy and strict output',async()=>{
 const policy={path:'/protected/file',kind:'file',owners:[0],filesystems:['zfs','overlayfs'],allowMissing:true,timeoutMs:1000};let calls=0;
 const runner=async(exe,args,options)=>{calls++;assert.equal(exe,'sh');assert.deepEqual(args.slice(-6),['/protected/file','file','yes','0','no','zfs overlayfs']);assert.equal(options.timeoutMs,1000);return {code:0,stdout:'TOOLKIT_ACL_OK=0:absent\n',stderr:''};};
 assert.deepEqual(await verifyProtectedPathAcl(runner,policy),{runnerUid:0,state:'absent'});assert.equal(calls,1);
 for(const opts of [{owners:[]},{filesystems:['nfs']},{path:'/unsafe/../file'},{timeoutMs:0}])await assert.rejects(verifyProtectedPathAcl(runner,{...policy,...opts}));assert.equal(calls,1);
 for(const response of [null,{code:0,stdout:'TOOLKIT_ACL_OK=0:present\nextra',stderr:''},{code:0,stdout:'TOOLKIT_ACL_OK=0:present\n',stderr:'unexpected'},{code:1,stdout:'ERROR=acl_unsupported\n',stderr:''}])await assert.rejects(verifyProtectedPathAcl(async()=>response,policy));
});
test('real shell ACL preflight with synthetic filesystem/tool evidence checks path and rejects unsafe ACLs',async()=>{
 const root=await mkdtemp(join(homedir(),'.toolkit-acl31-'));try{
  const bin=join(root,'bin'), dir=join(root,'data');await mkdir(bin,{mode:0o700});await mkdir(dir,{mode:0o700});
  const script=join(bin,'getfacl');await writeFile(script,'#!/bin/sh\nprintf "user::rwx\\ngroup::---\\nother::---\\n"\n',{mode:0o700});
  const path=join(dir,'file');const policy={path,kind:'file',allowMissing:true,owners:[0,process.getuid()],filesystems:['overlayfs','ext2/ext3','xfs','btrfs','tmpfs'],timeoutMs:5000};
  const run=async(exe,args,opts)=>{const r=spawnSync(exe,args,{encoding:'utf8',timeout:opts.timeoutMs,env:{...process.env,PATH:bin+':'+process.env.PATH}});return {code:r.status,stdout:r.stdout,stderr:r.stderr};};
  assert.equal((await verifyProtectedPathAcl(run,policy)).state,'absent');await assert.rejects(verifyProtectedPathAcl(run,{...policy,allowMissing:false}),/env_not_regular/);await writeFile(path,'unchanged',{mode:0o600});assert.equal((await verifyProtectedPathAcl(run,policy)).state,'present');
  await chmod(dir,0o770);await assert.rejects(verifyProtectedPathAcl(run,policy),/group_or_world_writable/);await chmod(dir,0o700);
  await writeFile(script,'#!/bin/sh\nprintf "user::rwx\\nuser:12345:r-x\\ngroup::---\\nmask::r-x\\nother::---\\n"\n');await assert.rejects(verifyProtectedPathAcl(run,policy),/acl_extended/);
  await writeFile(script,'#!/bin/sh\nprintf "user::rwx\\ngroup::---\\nother::---\\ndefault:user::rwx\\n"\n');await assert.rejects(verifyProtectedPathAcl(run,policy),/acl_extended/);
  await writeFile(script,'#!/bin/sh\nprintf "user::rwx\\ngroup::---\\nother::---\\n"\n');await rm(path);await symlink('/nonexistent',path);await assert.rejects(verifyProtectedPathAcl(run,policy),/env_not_regular/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('synthetic ZFS evidence requires known ACL type and fails closed on NFSv4 or failed queries',async()=>{
 const root=await mkdtemp(join(homedir(),'.toolkit-zfs31-'));try{
  const bin=join(root,'bin'), dir=join(root,'data');await mkdir(bin,{mode:0o700});await mkdir(dir,{mode:0o700});
  const tool=async(name,text)=>writeFile(join(bin,name),'#!/bin/sh\n'+text+'\n',{mode:0o700});
  await tool('stat','if [ "$1" = -f ]; then for last do :; done; case "$last" in "$FIXTURE_DATA"|"$FIXTURE_DATA"/*) printf "zfs\\n"; exit 0;; esac; fi; exec /usr/bin/stat "$@"');
  await tool('findmnt','[ "$1 $2 $3 $4" = "-n -o SOURCE -T" ] || exit 2; printf "%s\\n" "pool/fixture[/subdir]"');
  await tool('zfs','[ "$*" = "get -H -o value acltype pool/fixture" ] || exit 2; [ "$FIXTURE_ACL" != error ] || exit 3; printf "%s\\n" "$FIXTURE_ACL"');
  await tool('getfacl','printf "user::rwx\\ngroup::---\\nother::---\\n"');
  let acl='off';const run=async(exe,args,opts)=>{const r=spawnSync(exe,args,{encoding:'utf8',timeout:opts.timeoutMs,env:{...process.env,PATH:bin+':'+process.env.PATH,FIXTURE_DATA:dir,FIXTURE_ACL:acl}});return {code:r.status,stdout:r.stdout,stderr:r.stderr};};
  const policy={path:join(dir,'file'),kind:'file',allowMissing:true,owners:[0,process.getuid()],filesystems:['zfs','overlayfs','ext2/ext3','xfs','btrfs','tmpfs'],timeoutMs:5000};
  for(const valid of ['off','posix','posixacl']){acl=valid;assert.equal((await verifyProtectedPathAcl(run,policy)).state,'absent');}
  for(const invalid of ['nfsv4','unknown','error']){acl=invalid;await assert.rejects(verifyProtectedPathAcl(run,policy),/acl_unsupported|acl_zfs_type/);}
  acl='off';await assert.rejects(verifyProtectedPathAcl(run,{...policy,filesystems:policy.filesystems.filter(s=>s!=='zfs')}),/acl_unsupported/);
 }finally{await rm(root,{recursive:true,force:true});}
});
