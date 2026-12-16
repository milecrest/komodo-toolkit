import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {runUtilityWithFiles} from '../packages/core/dist/index.js';
const image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
const id='d'.repeat(64);
const base={image,files:[{source:'/protected/file',destination:'file'}],argv:['true'],owners:[0],trustedAcl:true,maxBytes:1024,timeoutMs:5000};
const ok=(stdout='')=>({code:0,stdout,stderr:''});

test('staging preflight identifies all missing host prerequisites without archive or Docker cleanup',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-stage24-'));const oldPath=process.env.PATH,oldTmp=process.env.TMPDIR;
 try{
  const bin=join(dir,'bin'),scratch=join(dir,'scratch');await mkdir(bin);await mkdir(scratch);
  // A deliberately restricted PATH, with a working sh supplied by absolute path.
  // No actual Docker or temporary-file tools are visible to the preflight.
  process.env.PATH=bin;process.env.TMPDIR=scratch;
  const run=localCommandRunner({maxOutputBytes:65536});const calls=[];
  const runner=(exe,args,options)=>{calls.push(exe);return run(exe==='sh'?'/bin/sh':exe,args,options);};
  await assert.rejects(runUtilityWithFiles(runner,base),e=>e.message.includes('missing required host tools: docker, tar, mktemp')&&e.message.includes('sha256sum')&&e.message.includes('staging not started'));
  assert.deepEqual(calls,['sh']);assert.deepEqual(await readdir(scratch),[]);
 }finally{process.env.PATH=oldPath;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;await rm(dir,{recursive:true,force:true});}
});

test('malformed or unrelated prerequisite diagnostics cannot skip owned cleanup',async()=>{
 for(const kind of ['unknown','duplicate','extra','unrelated','no marker','stdout','container marker']){
  let name;const calls=[];
  const runner=async(exe,args)=>{calls.push([exe,...args]);if(exe==='sh'){
   name=args[args.indexOf('--name')+1];const marker=args.find(x=>/^TOOLKIT_STAGE_PREFLIGHT_[a-f0-9]{32}$/.test(x));assert.ok(marker);
   const completion=args.find(x=>/^TOOLKIT_STAGE_COMPLETE_[a-f0-9]{32}$/.test(x));assert.ok(completion);
   assert.ok(args.indexOf(marker)<args.indexOf('run'));
   const prefix=marker+':MISSING_TOOL:';
   return {code:127,stdout:kind==='stdout'?'partial':'',stderr:{unknown:prefix+'unknown-tool\n',duplicate:prefix+'tar\n'+prefix+'tar\n',extra:prefix+'tar\nother\n',unrelated:'another:MISSING_TOOL:tar\n','no marker':'tar not found\n',stdout:prefix+'tar\n','container marker':completion+':MISSING_TOOL:tar\n'}[kind]};
  }assert.equal(args[1],'inspect');return {code:1,stdout:'',stderr:'not found'};};
  await assert.rejects(runUtilityWithFiles(runner,base),/cleanup unconfirmed/);assert.equal(calls.length,2);assert.equal(calls[1][3],name);
 }
});

test('staged failure confirms removal only using a fresh exact immutable-ID query and one cleanup budget',async()=>{
 for(const outcome of ['absent','present','failed','malformed']){
  let name;const calls=[];const budgets=[];
  const runner=async(exe,args,options)=>{calls.push([exe,...args]);if(exe==='sh'){name=args[args.indexOf('--name')+1];return {code:27,stdout:'',stderr:''};}
   budgets.push(options.timeoutMs);
   if(args[1]==='inspect')return ok(JSON.stringify([{Id:id,Name:'/'+name,Config:{Labels:{'io.komodo-toolkit.operation':name}}}]));
   if(args[0]==='rm'){assert.deepEqual(args,['rm','--force',id]);return ok(id+'\n');}
   assert.deepEqual(args,['ps','--all','--quiet','--no-trunc','--filter','id='+id]);
   if(outcome==='failed')return {code:1,stdout:'',stderr:'synthetic-private'};
   return ok(outcome==='absent'?'':outcome==='present'?id+'\n':'unparseable response');
  };
  await assert.rejects(runUtilityWithFiles(runner,base),e=>e.message.includes('exit 27')&&!e.message.includes('synthetic-private')&&(outcome==='absent'?e.message.includes('removal confirmed by live ID query'):e.message.includes('removal requested; container cleanup unconfirmed')));
  assert.equal(calls.length,4);assert.ok(budgets.every((b,i)=>b>0&&b<=5000&&(i===0||b<=budgets[i-1])));
 }
});
