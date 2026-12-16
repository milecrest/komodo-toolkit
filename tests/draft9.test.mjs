import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../packages/core/dist/index.js';
import {mockKomodo} from '../packages/testkit/dist/index.js';
import {execFileSync} from 'node:child_process';
const name='EXAMPLE_SETTINGS', description='example.org/team/app/production', value='{"port":8080}';
const variable={name,description,value,is_secret:false};
const read=response=>({method:'read',type:'GetVariable',params:{name},response});
const absent={method:'read',type:'GetVariable',params:{name},rejection:{status:500,result:{error:`no variable found with given name: ${name}`}}};
const create={method:'write',type:'CreateVariable',params:{name,value,description,is_secret:false},response:variable};
const update={method:'write',type:'UpdateVariableValue',params:{name,value},response:variable};
const budget=1000;
test('owned variable creation requires confirmed absence; update requires exact existing ownership',async()=>{
 for(const [steps,mode] of [[[absent,create],'create'],[[read({...variable,value:'old'}),update],'update']]){
  const api=mockKomodo(steps);await core.writeOwnedVariable(api,name,value,mode,budget,description);api.assertDone();
 }
 for(const [steps,mode] of [[[read(variable)],'create'],[[absent],'update']]){
  const api=mockKomodo(steps);await assert.rejects(core.writeOwnedVariable(api,name,value,mode,budget,description));api.assertDone();
 }
});
test('foreign, unmarked, secret, malformed and wrong-name variables never reach a write',async()=>{
 const {description:_omitted,...unmarked}=variable;
 for(const response of [{...variable,description:'another-app'},{...variable,description:''},unmarked,{...variable,description:null},{...variable,is_secret:true},{...variable,name:'OTHER'},{...variable,value:42}]){
  for(const mode of ['create','update']){
   const api=mockKomodo([read(response)]);await assert.rejects(core.writeOwnedVariable(api,name,value,mode,budget,description));api.assertDone();
  }
 }
});
test('ownership preflight returns only state; invalid owners and transport failures fail closed',async()=>{
 for(const [step,state] of [[absent,'absent'],[read(variable),'owned']]){const api=mockKomodo([step]);assert.equal(await core.checkVariableOwnership(api,name,description,budget),state);api.assertDone();}
 for(const invalid of ['', ' ', ' x', 'x\n', null, 1]){const api=mockKomodo([]);await assert.rejects(core.writeOwnedVariable(api,name,value,'create',budget,invalid),/ownership description/);api.assertDone();}
 for(const error of [{status:403,result:{error:'denied'}},{status:500,result:{error:'no variable found with given name: OTHER'}},new Error('offline')]){
  const api=mockKomodo([{...absent,rejection:error}]);await assert.rejects(core.writeOwnedVariable(api,name,value,'create',budget,description),/read failed/);api.assertDone();
 }
 const invalid=mockKomodo([]);await assert.rejects(core.writeOwnedVariable(invalid,name,value,'upsert',budget,description));invalid.assertDone();
});
test('native write response must preserve ownership; uncertain or rejected writes are never retried',async()=>{
 for(const response of [{...variable,description:'foreign'},{...variable,description:undefined},{...variable,value:'wrong'},{...variable,is_secret:true},{...variable,name:'OTHER'}]){
  const api=mockKomodo([read(variable),{...update,response}]);await assert.rejects(core.writeOwnedVariable(api,name,value,'update',budget,description),/remote change may have occurred/);api.assertDone();
 }
 const api=mockKomodo([absent,{...create,response:undefined,rejection:{status:409,result:{error:'collision'}}}]);await assert.rejects(core.writeOwnedVariable(api,name,value,'create',budget,description),/write failed/);api.assertDone();
});
test('explicit description in manifest is native metadata only and leaves JSON and legacy rendering unchanged',async()=>{
 const manifest={version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema:{version:1,fields:[{key:'PORT',type:'integer'}]}},variable:{name,fields:{port:'PORT'},resourceOutput:'variables.toml'}};
 const original=await core.generateIntegration(manifest,async()=>'{"PORT":8080}');
 const owned=await core.generateIntegration({...manifest,variable:{...manifest.variable,description}},async()=>'{"PORT":8080}');
 assert.deepEqual(owned.variable,original.variable);assert.equal(original.variable.value,value);
 const parsed=JSON.parse(execFileSync('python3',['-c','import sys,tomllib,json;print(json.dumps(tomllib.loads(sys.stdin.read())))'],{input:owned.files['variables.toml'],encoding:'utf8'}));
 assert.deepEqual(parsed.variable,[variable]);assert.equal(original.files['variables.toml'],core.renderVariable(name,value));assert.ok(!original.files['variables.toml'].includes('description'));
 await assert.rejects(core.generateIntegration({...manifest,variable:{...manifest.variable,description:''}},async()=>assert.fail('read before declaration validation')),/description/);
});
test('native resource validation recognizes singular and plural aliases without missing collisions',async()=>{
 const single={variable:[{name}]},plural={variables:[{name}]};
 for(const doc of [single,plural])for(const type of ['variable','variables'])core.validateResourceReferences(doc,[type],[{type:'variable',name}]);
 assert.throws(()=>core.validateResourceReferences({...single,...plural},['variable']),/Duplicate native/);
 assert.throws(()=>core.validateResourceReferences({variables:[{name},{name}]},['variable']),/Duplicate resource/);
 await assert.rejects(core.validateResourceFiles({'a.toml':'a','b.toml':'b'},['variable'],async text=>text==='a'?single:plural),/Duplicate resource/);
 assert.throws(()=>core.validateResourceReferences(single,['variable','variables']),/Invalid resource type/);
});
test('direct resource validation and rendering reject accessor-backed arrays without executing getters',async()=>{
 let calls=0;const trap=v=>{const a=[v];Object.defineProperty(a,'0',{get(){calls++;return v;},enumerable:true});return a;};
 const action={name:'sample',source:'console.log(1)'};
 assert.throws(()=>core.renderActions(trap(action)),/array/i);
 assert.throws(()=>core.renderActions([{...action,tags:trap('tag')}]),/array/i);
 assert.throws(()=>core.validateResourceReferences({actions:trap(action)},['action']),/array/i);
 assert.throws(()=>core.validateResourceReferences({action:[{...action,tags:trap('tag')}]},['action']),/array/i);
 assert.throws(()=>core.validateResourceReferences({},['action'],trap({type:'action',name:'x'})),/array/i);
 await assert.rejects(core.validateResourceFiles({'a.toml':'data'},['action'],async()=>({actions:trap(action)})),/array/i);
 assert.throws(()=>core.renderActions(Array(1)),/array/i);assert.equal(calls,0);
});
