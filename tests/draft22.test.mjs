import test from 'node:test';
import assert from 'node:assert/strict';
import * as k from '../packages/core/dist/index.js';

test('form keeps original required fields, choices, validators and confirmation through asynchronous prompts',async()=>{
 const schema={version:1,fields:[{key:'NAME',type:'string',required:true,choices:['good'],validators:['accepted']},{key:'SECOND',type:'string',required:true,when:{key:'NAME',equals:'good'}}]};
 const existing={SECOND:'original'};const validators={accepted:v=>v==='good'};const opts={timeoutMs:5000,confirm:true,validators};let prompts=0,confirms=0;
 const result=await k.collectConfiguration(schema,existing,{async prompt(p){
  prompts++;
  if(prompts===1){schema.fields[0].choices[0]='bad';schema.fields[0].required=false;schema.fields[1].when.equals='bad';schema.fields.splice(1);p.field.choices[0]='bad';p.field.validators.length=0;opts.confirm=false;validators.accepted=()=>true;existing.SECOND='changed';return {kind:'value',value:'bad'};}
  if(prompts===2){assert.equal(p.error,'Invalid value for NAME');assert.deepEqual(p.field.choices,['good']);return {kind:'value',value:'good'};}
  assert.equal(p.field.key,'SECOND');assert.equal(p.current,'original');return {kind:'default'};
 },async confirm(){confirms++;return false;}},opts);
 assert.equal(result,null);assert.equal(prompts,3);assert.equal(confirms,1);
});

test('form snapshot rejects getter-backed schema arrays before invoking a prompt or accessor',async()=>{
 let reads=0;const choices=['good'];Object.defineProperty(choices,0,{enumerable:true,get(){reads++;return 'good';}});
 await assert.rejects(k.collectConfiguration({version:1,fields:[{key:'VALUE',type:'string',choices}]},{},{async prompt(){assert.fail('unexpected prompt');}},{timeoutMs:1000}),/array/i);assert.equal(reads,0);
});

test('protected checkout keeps the initial trusted owners across asynchronous ancestry checks',async()=>{
 const owners=[0];let inspections=0;const inspect=async path=>{inspections++;if(path==='/'){owners.push(9876);return {canonical:path,kind:'directory',uid:0,mode:0o755};}return {canonical:path,kind:'directory',uid:9876,mode:0o755};};
 await assert.rejects(k.assertProtectedPath('/fixture/checkout',inspect,owners),/Unprotected path/);assert.equal(inspections,2);
});

test('Git metadata preflight retains the original authorized owner list during enumeration',async()=>{
 const owners=[0];let reads=0;
 const runner=async(exe,args)=>{if(exe==='sh'&&args[1].includes('realpath')){const path=args.at(-1);owners.push(9876);return {code:0,stdout:`directory\n0 755\n${path}\n`,stderr:''};}
 if(exe==='find'){reads++;const root='/fixture/.git';return {code:0,stdout:[`d\t0\t755\t2\t${root}`,`f\t9876\t644\t1\t${root}/config`,`f\t0\t644\t1\t${root}/HEAD`,`d\t0\t755\t2\t${root}/objects`].join('\0')+'\0',stderr:''};}assert.fail('unsafe config read');};
 await assert.rejects(k.validateGitMetadata(runner,{checkout:'/fixture',owners,trustedAcl:true,maxEntries:100,timeoutMs:5000}),/Unsafe Git metadata/);assert.equal(reads,1);
});

test('terminal command and form failures report unconfirmed cleanup without leaking transport errors',async()=>{
 const client={async execute_server_terminal(){throw Error('synthetic private transport error');},async write(){throw Error('synthetic private cleanup error');}};
 const both=kind=>e=>e.message.includes(`Terminal ${kind} failed`)&&e.message.includes('cleanup unconfirmed')&&!e.message.includes('synthetic private');
 await assert.rejects(k.runTerminalCommand(client,'fixture',['true'],{timeoutMs:1000,cleanupMs:1000,maxOutputChars:100}),both('command'));
 await assert.rejects(k.collectTerminalConfiguration(client,'fixture',{version:1,fields:[{key:'VALUE',type:'string',required:true}]},{},{timeoutMs:1000,cleanupMs:1000,maxOutputChars:100,maxInputChars:20,onTerminal(){}}),both('form'));
});

test('terminal output bounds cannot be raised during the native operation',async()=>{
 const options={timeoutMs:1000,cleanupMs:1000,maxOutputChars:4};let deletes=0;
 const client={async execute_server_terminal(p,c){options.maxOutputChars=1000;c.onLine('12345');c.onFinish('0');},async write(){deletes++;return {};}};
 await assert.rejects(k.runTerminalCommand(client,'fixture',['true'],options),/exceeded output budget/);assert.equal(deletes,1);
});

test('missing-tool diagnostics compare against the originally requested tools',async()=>{
 const tools=['python3','git'];const r=await k.missingHostTools(async(exe,args)=>{assert.deepEqual(args.slice(-2),tools);tools.splice(0,2,'other');return {code:0,stdout:'python3\n',stderr:''};},tools,1000);assert.deepEqual(r,['python3']);
});

test('terminal form request errors are sanitized even when cleanup succeeds',async()=>{
 let deletes=0;const client={async execute_server_terminal(){throw Error('synthetic private transport error');},async write(){deletes++;return {};}};
 await assert.rejects(k.collectTerminalConfiguration(client,'fixture',{version:1,fields:[{key:'VALUE',type:'string',required:true}]},{},{timeoutMs:1000,cleanupMs:1000,maxOutputChars:100,maxInputChars:20,onTerminal(){}}),e=>e.message.includes('Terminal form request failed')&&!e.message.includes('synthetic private'));assert.equal(deletes,1);
});

test('raw terminal command retains the original explicitly supplied redaction values',async()=>{
 const secrets=['synthetic-secret'];const opts={timeoutMs:1000,cleanupMs:1000,maxOutputChars:100,secrets};
 const client={async execute_server_terminal(p,c){secrets.length=0;c.onLine('synthetic-secret');c.onFinish('0');},async write(){return {};}};
 assert.equal(await k.runTerminalCommand(client,'fixture',['true'],opts),'[REDACTED]\n');
});
