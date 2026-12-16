import test from 'node:test';
import assert from 'node:assert/strict';
import {findOpenPull,createPull,updatePull,pullDeploymentImageVerified} from '../packages/core/dist/index.js';
const json=(x)=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});
const target=()=>({repository:'example/demo',head:'install',base:'main'});
const pr=(t=target())=>({number:7,state:'open',html_url:`https://github.com/${t.repository}/pull/7`,head:{ref:t.head,repo:{full_name:t.repository}},base:{ref:t.base,repo:{full_name:t.repository}}});
const opts=(fetch)=>({token:'fixture-original',maxResponseBytes:10000,timeoutMs:1000,fetch});

test('GitHub PR lookup and creation validate against the initially requested identity',async()=>{
 for(const kind of ['find','create']){
  const t=target();let requests=0;const o=opts(async(url,init)=>{requests++;assert.ok(url.startsWith('https://api.github.com/repos/example/demo/pulls'));if(kind==='create')assert.equal(JSON.parse(init.body).head,'install');t.head='unrelated';return json(kind==='find'?[pr(t)]:pr(t));});
  await assert.rejects(kind==='find'?findOpenPull(t,o):createPull(t,{title:'Fixture',body:''},o),/identity mismatch/);assert.equal(requests,1);
 }
});

test('GitHub PR edit retains verified identity and initial transport credentials, with no patch on mismatched lookup',async()=>{
 const t=target();let calls=[];const o=opts(async(url,init)=>{calls.push([url,init.method,init.headers.Authorization,init.body]);if(init.method==='GET'){t.head='other';t.repository='other/demo';o.token='changed-token';o.maxResponseBytes=1;o.fetch=async()=>assert.fail('replacement transport');return json(pr());}return json(pr());});
 assert.deepEqual(await updatePull(t,7,{title:'Reviewed',body:'Exact'},o),{number:7,url:pr().html_url});
 assert.deepEqual(calls.map(c=>c.slice(0,3)),[['https://api.github.com/repos/example/demo/pulls/7','GET','Bearer fixture-original'],['https://api.github.com/repos/example/demo/pulls/7','PATCH','Bearer fixture-original']]);assert.deepEqual(JSON.parse(calls[1][3]),{title:'Reviewed',body:'Exact'});
 const wrong=target();let writes=0;
 await assert.rejects(updatePull(wrong,7,{title:'x',body:''},opts(async(url,init)=>{if(init.method==='PATCH')writes++;wrong.head='other';return json(pr(wrong));})),/identity mismatch/);assert.equal(writes,0);
});

test('native pull diagnostics use only explicitly failed stages of the exact completed Update',async()=>{
 const deployment='1'.repeat(24),server='2'.repeat(24),id='3'.repeat(24),image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
 const base={_id:{$oid:id},operation:'PullDeployment',target:{type:'Deployment',id:deployment}};
 const logs=[{success:true,stdout:'SUCCESS-DETAIL'},{stdout:'UNKNOWN-DETAIL'},{success:'false',stdout:'MALFORMED-DETAIL'},{success:false,stage:'pull',stderr:' ',stdout:'PASSWORD=synthetic-secret\nmanifest unavailable'}];
 for(const mode of ['valid','wrong-update','invalid-status','unknown-success']){
  let pulls=0,reads=0;
  const client={async read(type){if(type==='GetDeployment')return {_id:{$oid:deployment},name:'fixture',config:{server_id:server,swarm_id:'',image:{type:'Image',params:{image}},image_registry_account:''}};if(type==='GetServer')return {_id:{$oid:server},name:'server',config:{enabled:true,address:'fixture'}};assert.equal(type,'GetUpdate');reads++;return {...base,_id:{$oid:mode==='wrong-update'?'4'.repeat(24):id},status:mode==='invalid-status'?'Invalid':'Complete',success:mode==='unknown-success'?'false':false,logs};},async execute(){pulls++;return {...base,status:'InProgress',success:false,logs:[{success:false,stdout:'UNCONFIRMED-PARTIAL'}]};}};
  const runner=async(exe,args)=>{assert.equal(exe,'docker');assert.equal(args[0],'info');return {code:0,stdout:'daemon',stderr:''};};
  await assert.rejects(pullDeploymentImageVerified(client,runner,{deployment:{id:deployment},serverId:server,image,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000,intervalMs:1}),e=>{assert.match(e.message,/Pull verification failed/);for(const text of ['SUCCESS-DETAIL','UNKNOWN-DETAIL','MALFORMED-DETAIL','UNCONFIRMED-PARTIAL','synthetic-secret'])assert.ok(!e.message.includes(text),text);assert.equal(e.message.includes('manifest unavailable'),mode==='valid');return true;});assert.equal(pulls,1);assert.equal(reads,1);
 }
});
