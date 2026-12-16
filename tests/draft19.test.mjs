import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,stat,mkdir,rm,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import * as k from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const run=localCommandRunner({maxOutputBytes:1048576});
const oid='1'.repeat(24),server='2'.repeat(24),image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);

test('guarded variable creation requires structured identity-specific native absence, not a matching transport exception',async()=>{
 const name='FIXTURE',description='fixture-owner',message=`no variable found with given name: ${name}`;
 let writes=0;
 for(const error of [new Error(message),message,{status:503,result:{error:message}},{status:500,result:{error:message+'!'}}]){
  const client={async read(){throw error;},async write(){writes++;throw Error('Unexpected mutation');}};
  await assert.rejects(k.checkVariableOwnership(client,name,description,1000),/read failed/);
  await assert.rejects(k.writeOwnedVariable(client,name,'{}','create',1000,description),/read failed/);
 }
 assert.equal(writes,0);
 const native={async read(){throw {status:500,result:{error:message,trace:[]}};},async write(type,p){assert.equal(type,'CreateVariable');writes++;return p;}};
 await k.writeOwnedVariable(native,name,'{}','create',1000,description);assert.equal(writes,1);
 // The independently retained historical read helper still recognizes its old adapter contract.
 assert.equal(await k.readVariable({async read(){throw Error(message);}},name,1000),null);
});

test('remote atomic file write bounds excess transport bytes before disk publication and cleans owned temporary data',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-write19-'));try{
  const bin=join(dir,'bin'),path=join(dir,'settings'),observed=join(dir,'observed');await mkdir(bin);await writeFile(path,'original',{mode:0o600});
  // Inspect the private file immediately before its normal cleanup; no substitute publication tool.
  await writeFile(join(bin,'rm'),`#!/bin/sh\nfor arg do case "$arg" in */.toolkit-write.*) stat -c %s -- "$arg" > '${observed}' || exit 1;; esac; done\nexec /bin/rm "$@"\n`,{mode:0o700});
  const runner=(exe,args,opts)=>run('env',[`PATH=${bin}:/usr/bin:/bin`,exe,...args],{...opts,stdin:'x'.repeat(100000)});
  await assert.rejects(k.writeRemoteFileAtomic(runner,{path,contents:'abc',mode:0o600,replace:true,owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,timeoutMs:5000}),/exit 28/);
  assert.equal((await readFile(observed,'utf8')).trim(),'4');assert.equal(await readFile(path,'utf8'),'original');assert.ok(!(await readdir(dir)).some(n=>n.startsWith('.toolkit-write.')));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('utility staging rejects non-string image and non-UTF-8 argv before contacting the runner',async()=>{
 let calls=0;const runner=async()=>{calls++;throw Error('Unexpected host call');};
 const options={image,files:[{source:'/fixture/file',destination:'file'}],argv:['true'],owners:[0],trustedAcl:true,maxBytes:100,timeoutMs:5000};
 for(const invalid of [{image:{toString(){throw Error('Unexpected coercion');}}},{argv:['true','\ud800']},{argv:['true',null]}])await assert.rejects(k.runUtilityWithFiles(runner,{...options,...invalid}),/Invalid utility image or argument encoding/);
 assert.equal(calls,0);
});

test('verified pull requires a data-only exact deployment identity before any native or Docker call',async()=>{
 let calls=0;const client={async read(){calls++;},async execute(){calls++;}};const runner=async()=>{calls++;};
 const opts={deployment:{id:oid},serverId:server,image,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000};
 const accessor={get id(){assert.fail('Identity getter executed');}};
 for(const deployment of [accessor,Object.create({id:oid}),{id:[oid]},{id:oid,unrequested:true},{id:oid,name:'fixture'}])await assert.rejects(k.pullDeploymentImageVerified(client,runner,{...opts,deployment}));
 assert.equal(calls,0);
});
