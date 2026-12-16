import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,stat,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {runUtilityWithFiles,pullDeploymentImageVerified} from '../packages/core/dist/index.js';
const image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
const ok=(stdout='')=>({code:0,stdout,stderr:''});
const base={image,files:[{source:'/protected/file',destination:'file'}],argv:['true'],owners:[0],trustedAcl:true,maxBytes:1024,timeoutMs:1000};

test('utility staging refuses successful Docker status without exact unique in-container completion evidence',async()=>{
 for(const mode of ['missing','wrong','duplicate','trailing','nonzero']){
  const calls=[];
  const runner=async(exe,args)=>{calls.push([exe,...args]);if(exe==='sh'){
   const marker=args.find(x=>/^TOOLKIT_STAGE_COMPLETE_[a-f0-9]{32}$/.test(x));assert.ok(marker);assert.ok(args.includes('--log-driver=none'));
   const frame='\n'+marker+':0\n';
   return ok({missing:'partial',wrong:'\nOTHER:0\n',duplicate:frame+frame,trailing:frame+'unexpected',nonzero:'\n'+marker+':7\n'}[mode]);
  }return {code:1,stdout:'',stderr:'no matching owned container'};};
  await assert.rejects(runUtilityWithFiles(runner,base),/completion marker missing or invalid/);assert.equal(calls.filter(c=>c[0]==='sh').length,1);assert.equal(calls.some(c=>c[1]==='rm'),false);
 }
});

test('real utility extractor preserves exact stdout and applies an independent in-container command watchdog',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-stage23-'));const oldPath=process.env.PATH;const oldTmp=process.env.TMPDIR;
 try{
  const bin=join(dir,'bin'),scratch=join(dir,'scratch'),file=join(dir,'file'),dest=join(dir,'input');await mkdir(bin);await mkdir(scratch);await writeFile(file,'fixture');
  await writeFile(join(bin,'docker'),`#!/usr/bin/env python3\nimport os,sys\na=sys.argv[1:]\nif a[0]!='run': sys.exit(1)\nassert '--log-driver=none' in a\ni=a.index('python3'); code=a[i+2].replace('/work/input',${JSON.stringify(dest)})\nos.execvp('python3',['python3','-c',code,*a[i+3:]])\n`,{mode:0o700});
  process.env.PATH=bin+':'+oldPath;process.env.TMPDIR=scratch;
  const run=localCommandRunner({maxOutputBytes:65536});const owners=[...new Set([0,process.getuid(),(await stat(homedir())).uid])];
  const opts={...base,files:[{source:file,destination:'file'}],owners,timeoutMs:5000};
  for(const output of ['', 'no newline','line\n','\n\n','UTF-8 🐍']){assert.equal(await runUtilityWithFiles(run,{...opts,argv:['python3','-c',`import sys; sys.stdout.write(${JSON.stringify(output)})`]}),output);await rm(dest,{recursive:true,force:true});}
  // Deliberately let the synthetic host runner exceed its requested budget to
  // exercise the independent watchdog, not the host timeout or a real Docker daemon.
  const delayedRunner=(exe,args,options)=>run(exe,args,{...options,timeoutMs:6000});
  await assert.rejects(runUtilityWithFiles(delayedRunner,{...opts,timeoutMs:200,argv:['python3','-c','import time; time.sleep(10)']}),/exit 124/);
 }finally{process.env.PATH=oldPath;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;await rm(dir,{recursive:true,force:true});}
});

test('native pull diagnostics use failed stage stdout when stderr is empty and redact secrets',async()=>{
 const deployment='1'.repeat(24),server='2'.repeat(24),update='3'.repeat(24);let pulls=0;
 const client={async read(type){if(type==='GetDeployment')return {_id:{$oid:deployment},name:'fixture',config:{server_id:server,swarm_id:'',image:{type:'Image',params:{image}},image_registry_account:''}};if(type==='GetServer')return {_id:{$oid:server},name:'server',config:{enabled:true,address:'fixture'}};assert.fail('unexpected read');},async execute(){pulls++;return {_id:{$oid:update},operation:'PullDeployment',target:{type:'Deployment',id:deployment},status:'Complete',success:false,logs:[{success:true,stdout:'irrelevant successful stage'},{success:false,stage:'pull image',stderr:'  ',stdout:'PASSWORD=synthetic-secret\nmanifest unavailable'}]};}};
 const runner=async(exe,args)=>{assert.equal(exe,'docker');assert.equal(args[0],'info');return ok('daemon');};
 await assert.rejects(pullDeploymentImageVerified(client,runner,{deployment:{id:deployment},serverId:server,image,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000}),e=>e.message.includes('pull image:')&&e.message.includes('manifest unavailable')&&!e.message.includes('synthetic-secret')&&!e.message.includes('irrelevant successful stage'));
 assert.equal(pulls,1);
});
