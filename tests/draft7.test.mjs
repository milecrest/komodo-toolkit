import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as core from '../packages/core/dist/index.js';
import {writeArtifact} from '../packages/core/dist/files.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const run=localCommandRunner({maxOutputBytes:1_048_576});
test('scalar projection never invokes mapping getters or silently drops non-data properties',()=>{
 let called=false;const accessor={get output(){called=true;return 'source';}};
 assert.throws(()=>core.projectJson({source:'value'},accessor),/Invalid projection/);assert.equal(called,false);
 for(const fields of [null,[],{output:3},Object.create({output:'source'}),{[Symbol('x')]:'source'},Object.defineProperty({},'output',{value:'source'})])assert.throws(()=>core.projectJson({source:'value'},fields),/Invalid projection/);
 assert.equal(JSON.stringify(core.projectJson({source:'value'},{output:'source'})),'{"output":"value"}');
});
test('artifact replacement requires literal true and invalid options never change files',async()=>{
 const root=await mkdtemp(join(tmpdir(),'toolkit-replace-'));
 try{await writeArtifact(root,'out','initial');for(const replace of ['false',1,null,{}])await assert.rejects(writeArtifact(root,'out','changed',{replace}),/Invalid artifact replace/);let called=false;await assert.rejects(writeArtifact(root,'out','changed',Object.create({replace:true})),/Invalid artifact replace/);await assert.rejects(writeArtifact(root,'out','changed',{get replace(){called=true;return true;}}),/Invalid artifact replace/);assert.equal(called,false);assert.equal(await readFile(join(root,'out'),'utf8'),'initial');await writeArtifact(root,'out','approved',{replace:true});assert.equal(await readFile(join(root,'out'),'utf8'),'approved');}finally{await rm(root,{recursive:true,force:true});}
});
test('cancellation releases long polling interval timers rather than retaining the process',async()=>{
 const url=new URL('../packages/core/dist/index.js',import.meta.url).href;
 const script=`import {waitForReadiness,awaitUpdate} from ${JSON.stringify(url)};
 const a=new AbortController(),b=new AbortController();let calls=0;
 const p=waitForReadiness(async()=>{calls++;return false;},60000,50000,a.signal);
 const q=awaitUpdate({read:async()=>{throw Error('unexpected read');}},{id:'fixture',status:'InProgress'},60000,50000,b.signal);
 setTimeout(()=>{a.abort();b.abort();},50);
 const r=await Promise.allSettled([p,q]);if(calls!==1||r.some(x=>x.status!=='rejected'))process.exitCode=1;`;
 await promisify(execFile)(process.execPath,['--input-type=module','-e',script],{timeout:4000});
});
test('host runners reject nontext standard input before starting commands',async()=>{
 await assert.rejects(core.command(async()=>assert.fail('runner called'),'cat',[],100,{}),/Invalid command/);
 await assert.rejects(run('cat',[],{timeoutMs:1000,stdin:{}}),/Invalid command/);
});
test('protected path check rejects impossible mode values and unsafe owner identifiers',async()=>{
 const inspect=async p=>({canonical:p,kind:'directory',uid:0,mode:0x100000000});
 await assert.rejects(core.assertProtectedPath('/srv/fixture',inspect,[0]),/Unprotected/);
 await assert.rejects(core.assertProtectedPath('/srv/fixture',inspect,[Number.MAX_SAFE_INTEGER+1]),/Invalid trusted/);
});
test('TOML configuration and resource generation emit valid large finite numeric scalars',async()=>{
 const schema={version:1,fields:[{key:'VALUE',type:'number'}]};
 const parse=(format,text)=>core.parseStructuredConfig(format,text,run,3000);
 const manifest={version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema},resourceTemplates:[{entry:'template.toml',output:'komodo/resource.toml'}]};
 for(const value of [1e20,-1e20,-0]){
  const text=await core.formatStructuredConfigurationFile('toml',schema,'VALUE=1',{VALUE:value},run,3000);
  assert.ok(Object.is((await parse('toml',text)).VALUE,value));
  const result=await core.generateIntegration(manifest,async p=>p==='settings.json'?`{"VALUE":${Object.is(value,-0)?'-0':value}}`:'VALUE = {{config:VALUE}}\n');
  assert.ok(Object.is((await parse('toml',result.files['komodo/resource.toml'])).VALUE,value));
 }
});
