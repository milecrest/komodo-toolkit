import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {mockKomodo} from '../packages/testkit/dist/index.js';
const schema={version:1,fields:[{key:'NAME',type:'string',required:true}]};
const manifest={version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema}};
const image='example.invalid/utility@sha256:'+'a'.repeat(64);
function accessorArray(value,onAccess){const a=[value];Object.defineProperty(a,'0',{enumerable:true,get(){onAccess();return value;}});return a;}
test('schema validation rejects accessor-backed, sparse and extended declaration arrays without executing getters',()=>{
 let accesses=0;const trap=()=>accesses++;
 for(const fields of [accessorArray(schema.fields[0],trap),Array(1),Object.assign([...schema.fields],{extra:true})])assert.throws(()=>core.validateSchema({version:1,fields}),/array/i);
 for(const key of ['choices','placeholders'])for(const items of [accessorArray('example',trap),Array(1),Object.assign(['example'],{extra:true})])assert.throws(()=>core.validateSchema({version:1,fields:[{...schema.fields[0],[key]:items}]}),/array/i);
 assert.equal(accesses,0);
 core.validateSchema({version:1,fields:[{...schema.fields[0],choices:['valid'],placeholders:['invalid']}]});
});
test('manifest arrays reject non-data declarations before any reads or bundling',async()=>{
 let accesses=0;const trap=()=>accesses++;
 const cases=[{nativeFiles:accessorArray('compose.yml',trap)},{resourceTemplates:accessorArray({entry:'a',output:'b'},trap)},{actions:{output:'actions.toml',entries:accessorArray({name:'a',entry:'a.ts'},trap)}},{actions:{output:'actions.toml',entries:[{name:'a',entry:'a.ts',tags:accessorArray('tag',trap)}]}},{nativeFiles:Array(1)}];
 for(const c of cases)await assert.rejects(core.generateIntegration({...manifest,...c},async()=>assert.fail('read'),async()=>assert.fail('bundle')),/array/i);
 assert.equal(accesses,0);
});
test('generated form binding is validated independently of the native resource validator',async()=>{
 const form={...manifest,form:{schemaOutput:'form.json'},variable:{name:'SETTINGS',fields:{name:'NAME'},resourceOutput:'variable.toml'}};
 const paths=[];const result=await core.generateIntegration(form,async()=>'{"NAME":"fixture"}',undefined,{validateResource:async(path)=>paths.push(path)});
 const emitted=core.parseStrictJson(result.files['form.json']);core.validateSchema(emitted);
 assert.deepEqual(emitted,schema);assert.deepEqual(paths,['variable.toml']);
 assert.deepEqual(core.validateConfiguration(emitted,{NAME:'fixture'}),result.configuration);
});
test('invalid utility stdin or executable never invokes Docker, even for cleanup',async()=>{
 const runner=async()=>assert.fail('unexpected Docker command');
 await assert.rejects(core.runUtility(runner,image,['python3'],100,{}),/Invalid utility input/);
 for(const argv of [[],[''],['--privileged'],[null]])await assert.rejects(core.runUtility(runner,image,argv,100),/Invalid utility arguments/);
});
test('local runner keeps the output budget selected at creation even if options are mutated',async()=>{
 const settings={maxOutputBytes:4};const run=localCommandRunner(settings);settings.maxOutputBytes=Infinity;
 await assert.rejects(run('printf',['12345'],{timeoutMs:2000}),/output limit/);
 assert.equal((await run('printf',['1234'],{timeoutMs:2000})).stdout,'1234');
});
test('native mock distinguishes arrays with different lengths even when both have no enumerable entries',async()=>{
 const m=mockKomodo([{method:'read',type:'List',params:[],response:[]}]);
 await assert.rejects(m.read('List',Array(1)),/Unexpected/);
 assert.deepEqual(await m.read('List',[]),[]);m.assertDone();
});

test('raw terminal commands reject PTY control characters before native calls',async()=>{
 const client={execute_server_terminal:async()=>assert.fail('terminal opened'),write:async()=>assert.fail('terminal cleanup')};
 const opts={timeoutMs:200,cleanupMs:200,maxOutputChars:100};
 for(const args of [['printf','a\nb'],['printf','a\rb'],['printf','\x03'],['printf','\x1b'],['printf',null],Array(1)])await assert.rejects(core.runTerminalCommand(client,'fixture',args,opts),/Invalid terminal request/);
 await assert.rejects(core.runTerminalCommand(client,'bad\nserver',['true'],opts),/Invalid terminal request/);
});

test('terminal commands report rejected execution and cleanup without returning partial success',async()=>{
 const opts={timeoutMs:200,cleanupMs:200,maxOutputChars:100};let deletes=0;
 const client={async execute_server_terminal(){throw Error('denied');},async write(){deletes++;return {};}};
 await assert.rejects(core.runTerminalCommand(client,'fixture',['true'],opts),/failed/);assert.equal(deletes,1);
 const duplicate={...client,async execute_server_terminal(p,c){c.onFinish('0');c.onFinish('0');}};
 await assert.rejects(core.runTerminalCommand(duplicate,'fixture',['true'],opts),/failed/);assert.equal(deletes,2);
 await assert.rejects(core.runTerminalCommand({...duplicate,async write(){return {status:403};}},'fixture',['true'],opts),/cleanup unconfirmed/);
});

test('terminal forms reject malformed, duplicate, oversized and non-text responses and attempt owned cleanup',async()=>{
 const opts={timeoutMs:500,cleanupMs:200,maxOutputChars:200,maxInputChars:4,onTerminal:()=>{}};
 const cases=[
  {emit:(c,m)=>c.onLine(123),error:/not confirmed/},
  {emit:(c,m)=>c.onLine('x'.repeat(201)),error:/not confirmed/},
  {emit:(c,m)=>{c.onLine(m+'YQ==');c.onLine(m+'Yg==');},error:/not confirmed/},
  {emit:(c,m)=>c.onLine(m+'@@@@'),error:/encoding/},
  {emit:(c,m)=>c.onLine(m+'YWFhYWE='),error:/oversized/},
  {emit:(c,m)=>c.onLine(m+'Cg=='),error:/oversized/},
  {emit:(c,m)=>{c.onLine(m+'YQ==');c.onFinish('0');},error:/not confirmed/},
 ];
 for(const entry of cases){let name;let cleanup=0;
  const client={async execute_server_terminal(p,c){assert.equal(p.terminal,name);const marker=p.command.match(/__TOOLKIT_[a-f0-9]+__:/)?.[0];assert.ok(marker);entry.emit(c,marker);c.onFinish('0');},async write(t,p){assert.equal(t,'DeleteTerminal');assert.equal(p.terminal,name);cleanup++;return {};}};
  await assert.rejects(core.collectTerminalConfiguration(client,'fixture',schema,{}, {...opts,onTerminal:n=>name=n}),entry.error);assert.equal(cleanup,1);
 }
 const denied={async execute_server_terminal(p,c){const marker=p.command.match(/__TOOLKIT_[a-f0-9]+__:/)[0];c.onLine(marker+'YQ==');c.onFinish('0');},async write(){return {result:{error:'denied'}};}};
 await assert.rejects(core.collectTerminalConfiguration(denied,'fixture',schema,{},opts),/cleanup unconfirmed/);
});
