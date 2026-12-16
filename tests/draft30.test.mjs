import test from 'node:test';
import assert from 'node:assert/strict';
import {redact,redactDiagnostic,diagnosticText,checkExclusiveTagPrefix,preflightKomodoResources} from '../packages/core/dist/index.js';

test('diagnostics conceal inline suffix credentials and malformed remote host evidence',()=>{
 const examples=[
  ['failed customToken=synthetic-one,synthetic-two','synthetic-one','synthetic-two'],
  ['failed myPassword="synthetic-three with synthetic-four"','synthetic-three','synthetic-four'],
  ['HAVE="user:synthetic-five@!invalid-host"','synthetic-five'],
  ['REMOTE="user:synthetic-six@[::1]:repo"','synthetic-six'],
  ['HAVE="user:synthetic-seven@"','synthetic-seven'],
  ['log xSecret=synthetic-eight;synthetic-nine','synthetic-eight','synthetic-nine'],
  ['Authorization: Basic synthetic-ten','synthetic-ten'],
  [`HAVE="user:synthetic-eleven'quote@host"`,'synthetic-eleven'],
  [`REMOTE='user:synthetic-twelve"quote@host'`,'synthetic-twelve'],
 ];
 for(const [text,...values] of examples){const safe=redactDiagnostic(text);for(const value of values){assert.ok(!safe.includes(value),safe);assert.ok(!diagnosticText(text,100).includes(value));}assert.equal(redactDiagnostic(safe),safe);}
 assert.equal(redact(examples[0][0]),examples[0][0]);
 for(const text of ['REMOTE="git@example.invalid:repo"','HAVE="git@!invalid-host"','retry_count=2','status=ready'])assert.equal(redactDiagnostic(text),text);
});

test('resolved exclusive ownership check counts duplicates, preserves other namespaces and rejects invalid declarations',()=>{
 const expected='group:mine',prefix='group:';
 for(const [tags,status] of [[['group:mine','app:fixture'],'match'],[[],'missing-or-multiple'],[['group:other'],'foreign'],[['group:mine','group:other'],'missing-or-multiple'],[['group:mine','group:mine'],'missing-or-multiple']])assert.equal(checkExclusiveTagPrefix(tags,prefix,expected).status,status);
 for(const args of [[[], '', expected],[[],prefix,'other:mine'],[[],prefix,prefix],[Array(1),prefix,expected],[[null],prefix,expected]])assert.throws(()=>checkExclusiveTagPrefix(...args));
 let called=0;const arr=[];Object.defineProperty(arr,'0',{get(){called++;return expected;}});assert.throws(()=>checkExclusiveTagPrefix(arr,prefix,expected));assert.equal(called,0);
});

const oid='a'.repeat(24),owner='b'.repeat(24),other='c'.repeat(24),app='d'.repeat(24);
const catalog=[{name:'group:mine',_id:{$oid:owner}},{name:'group:other',_id:{$oid:other}},{name:'app:fixture',_id:{$oid:app}}];
const target={kind:'Stack',identity:{name:'fixture'},ownerTags:['app:fixture','group:mine'],exclusiveOwnerTag:{prefix:'group:',tag:'group:mine'}};
const response=tags=>({_id:{$oid:oid},name:'fixture',config:{},tags});
test('exact native preflight opts into exclusivity without changing required-tag subset behavior',async()=>{
 let calls=0;let tags=[owner,app];const client={async read(type,params){calls++;assert.equal(type,'GetStack');assert.deepEqual(params,{stack:'fixture'});return response(tags);}};
 const run=async(t=target,c=catalog)=>(await preflightKomodoResources(client,[t],c,5000))[0].status;
 assert.equal(await run(),'owned');tags=[owner,app,other];assert.equal(await run(),'conflict');
 const {exclusiveOwnerTag,...old}=target;assert.equal(await run(old),'owned');
 tags=[owner,owner,app];assert.equal(await run(),'conflict');tags=[other,app];assert.equal(await run(),'conflict');tags=[owner];assert.equal(await run(),'conflict');
 assert.equal(await run({kind:'Stack',identity:{name:'fixture'},exclusiveOwnerTag}),'owned');
 tags=[owner,'e'.repeat(24)];assert.equal(await run(),'unverifiable');
 tags=[owner,app];assert.equal(await run(target,[]),'unverifiable');
 const before=calls;for(const e of [{prefix:'',tag:'group:mine'},{prefix:'group:',tag:'else:mine'},{prefix:'group:',tag:'group:'},{prefix:'group:',tag:'group:mine',extra:true},null])assert.equal(await run({...target,exclusiveOwnerTag:e}),'unverifiable');assert.equal(calls,before);
});

test('exclusive ownership declaration is snapshotted before native reads; getters never invoked',async()=>{
 const t={...target,exclusiveOwnerTag:{...target.exclusiveOwnerTag}};const client={async read(){t.exclusiveOwnerTag.prefix='app:';t.exclusiveOwnerTag.tag='app:fixture';return response([owner,other,app]);}};
 const [result]=await preflightKomodoResources(client,[t],catalog,5000);assert.equal(result.status,'conflict');assert.deepEqual(result.target.exclusiveOwnerTag,target.exclusiveOwnerTag);
 let reads=0,getters=0;const e={prefix:'group:',get tag(){getters++;return 'group:mine';}};const [bad]=await preflightKomodoResources({async read(){reads++;}},[{...target,exclusiveOwnerTag:e}],catalog,5000);assert.equal(bad.status,'unverifiable');assert.equal(getters,0);assert.equal(reads,0);
});
