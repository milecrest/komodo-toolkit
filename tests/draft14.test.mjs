import test from 'node:test';
import assert from 'node:assert/strict';
import {awaitUpdate,renderActions,renderVariable,validateResourceReferences} from '../packages/core/dist/index.js';
import {readFile} from 'node:fs/promises';

test('native Update rejects impossible statuses and ambiguous identities without further requests',async()=>{
 const never={async read(){assert.fail('invalid Update must not poll');}};
 for(const initial of [{id:'one',_id:{$oid:'two'},status:'Complete',success:true},{id:'one',_id:{},status:'Complete',success:true},{id:'one\n',status:'Complete',success:true},{id:'one',status:'Unknown'}])await assert.rejects(awaitUpdate(never,initial,100,1),/identity|status/);
 for(const response of [{id:'other',_id:{$oid:'one'},status:'Complete',success:true},{_id:{$oid:'one'},status:'Unknown'}]){
  let reads=0;await assert.rejects(awaitUpdate({async read(type,p){assert.equal(type,'GetUpdate');assert.deepEqual(p,{id:'one'});reads++;return response;}},{id:'one',status:'Queued'},100,1),/identity|status/);assert.equal(reads,1);
 }
 const done={id:'one',_id:{$oid:'one'},status:'Complete',success:true};assert.equal(await awaitUpdate(never,done,100,1),done);
});

test('resource names that native Core interprets as Mongo IDs are rejected before generation',()=>{
 const name='0123456789abcdef01234567';
 for(const type of ['server','stack','deployment','build','repo','procedure','action','alerter','builder','resource_sync','swarm'])assert.throws(()=>validateResourceReferences({[type]:[{name}]},[type]),/Invalid resource reference/);
 assert.throws(()=>renderActions([{name,source:'console.log(1);'}]),/Invalid/);
 validateResourceReferences({repo:[{name:'a'+name}]},['repo']);
 // Ordinary variables have a name-only API, even if a valid variable name is hexadecimal.
 const variable='abcdefabcdefabcdefabcdef';assert.match(renderVariable(variable,'{}'),new RegExp(variable));
});

test('native resource header generation preserves TOML without literal interpolation tokens in Action-facing source',async()=>{
 const moduleText=await readFile(new URL('../packages/core/dist/resources.js',import.meta.url),'utf8');
 assert.ok(!moduleText.includes('[[action]]'));assert.ok(!moduleText.includes('[[variable]]'));
 assert.match(renderActions([{name:'fixture',source:'console.log(1);'}]),/^\[\[action\]\]\n/);
 assert.equal(renderVariable('FIXTURE','{}'),'[[variable]]\nname = "FIXTURE"\nvalue = "{}"\nis_secret = false\n');
});
