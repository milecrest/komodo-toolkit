import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../packages/core/dist/index.js';
import {mockKomodo} from '../packages/testkit/dist/index.js';
const schema={version:1,fields:[{key:'NAME',type:'string',required:true}]};
const manifest={version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema},variable:{name:'SETTINGS',fields:{name:'NAME'}}};
const description='example.org/fixture';
test('native variable name constraints are checked before any API request or generation read',async()=>{
 for(const name of ['bad-name','bad.name','bad name','1NAME','A'.repeat(501),'X\n','é']){
  const api=mockKomodo([]);
  await assert.rejects(core.writeOwnedVariable(api,name,'{}','create',100,description),/variable name/i);
  await assert.rejects(core.checkVariableOwnership(api,name,description,100),/variable name/i);
  await assert.rejects(core.writeVariable(api,name,'{}','create',100));api.assertDone();
  assert.throws(()=>core.renderVariable(name,'{}'),/variable name/i);
  await assert.rejects(core.generateIntegration({...manifest,variable:{...manifest.variable,name}},async()=>assert.fail('configuration read')),/variable name/i);
 }
 for(const name of ['_','a0','A'.repeat(500)])assert.ok(core.renderVariable(name,'{}'));
});
test('oversized native variable payloads are rejected even when manifest has no Resource Sync output',async()=>{
 const api=mockKomodo([]);const value='x'.repeat(10001);
 await assert.rejects(core.writeVariable(api,'SETTINGS',value,'create',100));
 await assert.rejects(core.writeOwnedVariable(api,'SETTINGS',value,'update',100,description));api.assertDone();
 assert.throws(()=>core.renderVariable('SETTINGS',value));
 await assert.rejects(core.generateIntegration(manifest,async()=>JSON.stringify({NAME:value})),/native limit/);
 const exact='x'.repeat(10000);assert.ok(core.renderVariable('SETTINGS',exact));
 const generated=await core.generateIntegration(manifest,async()=>JSON.stringify({NAME:'x'.repeat(9989)}));assert.equal(generated.variable.value.length,10000);
});
test('malformed terminal completion sequences fail closed rather than return success',async()=>{
 const options={timeoutMs:500,cleanupMs:500,maxOutputChars:200};
 for(const emit of [c=>{c.onFinish(undefined);c.onFinish('0');},c=>{c.onFinish('0');c.onLine('unexpected');},c=>{c.onFinish(0);c.onFinish('0');}]){
  let deletes=0;const client={async execute_server_terminal(p,c){emit(c);},async write(){deletes++;return {};}};
  await assert.rejects(core.runTerminalCommand(client,'server',['true'],options),/failed/);assert.equal(deletes,1);
 }
 await assert.rejects(core.runTerminalCommand({async execute_server_terminal(p,c){c.onFinish('0');},async write(){return [];}},'server',['true'],options),/cleanup unconfirmed/);
});
test('terminal form rejects malformed finish callbacks and output following completion',async()=>{
 const options={timeoutMs:500,cleanupMs:500,maxOutputChars:200,maxInputChars:20,onTerminal:()=>{}};
 for(const emit of [(c,m)=>{c.onFinish(undefined);c.onLine(m+'YQ==');c.onFinish('0');},(c,m)=>{c.onLine(m+'YQ==');c.onFinish('0');c.onLine('late');}]){
  let deletes=0;const client={async execute_server_terminal(p,c){emit(c,p.command.match(/__TOOLKIT_[a-f0-9]+__:/)[0]);},async write(){deletes++;return {};}};
  await assert.rejects(core.collectTerminalConfiguration(client,'server',schema,{},options),/not confirmed/);assert.equal(deletes,1);
 }
});
test('host checks reject sparse or malformed declarations before invoking any runner or path inspection',async()=>{
 for(const tools of [Array(1),[null],[123],['valid',undefined]])await assert.rejects(core.requireHostTools(async()=>assert.fail('host command'),tools,100),/Invalid tool/);
 await assert.rejects(core.assertProtectedPath('/tmp/path',async()=>assert.fail('path inspection'),Array(1)),/trusted owners/);
 const image='example.invalid/utility@sha256:'+'a'.repeat(64);
 await assert.rejects(core.runUtility(async()=>assert.fail('Docker command'),image,['python3'],100,undefined,[null]),/Invalid utility mount/);
});
