import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { shellQuote, encodeBase64Utf8, decodeBase64Utf8, sha256HexUtf8, redact, within, TimeoutError, assertAllowedArgs, isNotFound, readVariable, writeVariable, awaitUpdate, parseLiteralEnv, patchLiteralEnv, projectJson } from '../packages/core/dist/index.js';
import { mockKomodo } from '../packages/testkit/dist/index.js';
const name='APP_SETTINGS';
const ordinary={name,value:'{"port":8080}',is_secret:false,description:''};
const read=(response)=>({method:'read',type:'GetVariable',params:{name},response});
test('shell quoting preserves hostile-looking arguments literally',()=>{
  for (const value of ['', 'a b', "a'b", '$(echo BAD); `echo BAD`', 'one\ntwo', 'a\\b']) assert.equal(execFileSync('sh',['-c',`printf '%s' ${shellQuote(value)}`],{encoding:'utf8'}),value);
  assert.throws(()=>shellQuote('a\0b'));
});
test('UTF-8 base64, SHA-256',async()=>{
  const value='hello 🦎 日本語'; assert.equal(decodeBase64Utf8(encodeBase64Utf8(value)),value);
  assert.throws(()=>decodeBase64Utf8('/w=='));
  assert.equal(await sha256HexUtf8('abc'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('redaction and allowed args',()=>{
  const secrets=['ghp_abcdefghijklmnopqrstuvwxyz','super-secret','pass123','abc123'];
  const text=redact(`https://user:${secrets[2]}@example.com Bearer ${secrets[3]} ${secrets[0]} ${secrets[1]}`,['super-secret']);
  for(const s of secrets) assert.ok(!text.includes(s));
  assertAllowedArgs({one:1},['one']); assert.throws(()=>assertAllowedArgs({unknown:1},['one']));
});
test('bounded waits, cancellation, rejection, invalid budgets',async()=>{
  assert.equal(await within(async()=>7,100),7);
  await assert.rejects(within(()=>new Promise(()=>{}),5),TimeoutError);
  await assert.rejects(within(async()=>{throw new Error('failure')},100),/failure/);
  await assert.rejects(within(async()=>1,0),/Invalid/);
  const c=new AbortController(); const waiting=within(()=>new Promise(()=>{}),1000,c.signal); c.abort(); await assert.rejects(waiting,/cancelled/);
  let called=false; await assert.rejects(within(async()=>{called=true},100,c.signal));assert.equal(called,false);
});
test('strict absence classification',()=>{
  const error={status:500,result:{error:`no variable found with given name: ${name}`}};
  assert.ok(isNotFound(error,'Variable',name));
  for (const status of [200,401,403,429,502,503,'500']) assert.equal(isNotFound({...error,status},'Variable',name),false);
  assert.equal(isNotFound(error,'Variable','OTHER'),false);
  assert.equal(isNotFound(new Error('network not found'),'Variable',name),false);
  assert.ok(isNotFound(new Error('Did not find any Stack matching app'),'Stack','app'));
});
test('read variable: success, exact absence, denied, malformed, secret',async()=>{
  const good=mockKomodo([read(ordinary)]); assert.equal(await readVariable(good,name,100),ordinary.value);good.assertDone();
  const absent=mockKomodo([{method:'read',type:'GetVariable',params:{name},rejection:{status:500,result:{error:`no variable found with given name: ${name}`}}}]);assert.equal(await readVariable(absent,name,100),null);absent.assertDone();
  const denied=mockKomodo([{method:'read',type:'GetVariable',params:{name},rejection:{status:403,result:{error:'private value'}}}]);await assert.rejects(readVariable(denied,name,100),/^Error: Komodo variable read failed$/);denied.assertDone();
  for(const response of [null,{}, {...ordinary,name:'other'},{...ordinary,is_secret:true},{...ordinary,value:0}]) {const bad=mockKomodo([read(response)]);await assert.rejects(readVariable(bad,name,100));bad.assertDone();}
});
test('explicit variable create/update, no write to secret or on failed read',async()=>{
  const create=mockKomodo([{method:'write',type:'CreateVariable',params:{name,value:ordinary.value,description:'',is_secret:false},response:ordinary}]); await writeVariable(create,name,ordinary.value,'create',100);create.assertDone();
  const update=mockKomodo([read(ordinary),{method:'write',type:'UpdateVariableValue',params:{name,value:ordinary.value},response:ordinary}]);await writeVariable(update,name,ordinary.value,'update',100);update.assertDone();
  const secret=mockKomodo([read({...ordinary,is_secret:true})]);await assert.rejects(writeVariable(secret,name,ordinary.value,'update',100));secret.assertDone();
  const mismatch=mockKomodo([{method:'write',type:'CreateVariable',params:{name,value:ordinary.value,description:'',is_secret:false},response:{...ordinary,name:'other'}}]);await assert.rejects(writeVariable(mismatch,name,ordinary.value,'create',100));mismatch.assertDone();
});
test('poll update, remote failure, wrong identity and timeout',async()=>{
  const started={_id:{$oid:'123'},status:'InProgress'};const finished={...started,status:'Complete',success:true};
  const api=mockKomodo([{method:'read',type:'GetUpdate',params:{id:'123'},response:finished}]); assert.deepEqual(await awaitUpdate(api,started,100,1),finished);api.assertDone();
  await assert.rejects(awaitUpdate(mockKomodo([]),{...finished,success:false},100),/failed/);
  const wrong=mockKomodo([{method:'read',type:'GetUpdate',params:{id:'123'},response:{...finished,_id:{$oid:'456'}}}]);await assert.rejects(awaitUpdate(wrong,started,100,1),/identity/);wrong.assertDone();
  await assert.rejects(awaitUpdate({read:()=>new Promise(()=>{})},started,10,1),/timed out/);
});
test('literal env parsing and comment-preserving patch',()=>{
  const raw='# example\r\nPORT=8080\r\nTEXT=a=b # literal\r\nEMPTY=\r\n'; const parsed=parseLiteralEnv(raw);
  assert.equal(parsed.PORT,'8080');assert.equal(parsed.TEXT,'a=b # literal');assert.equal(parsed.EMPTY,'');
  const patched=patchLiteralEnv(raw,{PORT:'9000',EMPTY:null,NEW:'$(literal)'});assert.equal(patched,'# example\r\nPORT=9000\r\nTEXT=a=b # literal\r\nNEW=$(literal)\r\n');
  for(const bad of ['A=x\nA=y','__proto__=x','A=x\0y','export A=x','not an assignment'])assert.throws(()=>parseLiteralEnv(bad));
  assert.throws(()=>patchLiteralEnv(raw,{A:'x\ny'}));
});
test('JSON projection is exact, explicit and rejects unsafe inputs',()=>{
  const src={PORT:8080,HOST:'app.example',SECRET:'private',UNUSED:true};
  const result=projectJson(src,{port:'PORT',host:'HOST'},['SECRET']);assert.equal(JSON.stringify(result),'{"port":8080,"host":"app.example"}');
  assert.throws(()=>projectJson(src,{password:'SECRET'},['SECRET']));assert.throws(()=>projectJson(src,{x:'UNKNOWN'}));
  assert.throws(()=>projectJson(src,JSON.parse('{"__proto__":"PORT"}')));assert.throws(()=>projectJson({x:NaN},{x:'x'}));
  assert.throws(()=>projectJson(Object.create({x:1}),{x:'x'}));assert.throws(()=>projectJson({get x(){throw Error('must not run')}},{x:'x'}),/non-data/);
});
test('strict mocks reject unexpected calls and unused fixtures',async()=>{
  const api=mockKomodo([read(ordinary)]);assert.throws(()=>api.assertDone(),/unconsumed/);await assert.rejects(api.read('GetVariable',{name:'OTHER'}),/Unexpected/);await api.read('GetVariable',{name});api.assertDone();
});
