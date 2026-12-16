import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as k from '../packages/core/dist/index.js';
const oid='1'.repeat(24), tagId='2'.repeat(24), server='3'.repeat(24);
const response={_id:{$oid:oid},name:'fixture',tags:[tagId],config:{server_id:server}};

test('resource preflight preserves original ownership requirements and all selected targets during native I/O',async()=>{
 const targets=[{kind:'Stack',identity:{name:'fixture'},ownerTags:['expected'],serverId:server},{kind:'Deployment',identity:{id:oid},ownerTags:['expected']}];
 const catalog=[{name:'foreign',_id:{$oid:tagId}}];const calls=[];
 const client={async read(type,params){calls.push([type,params]);targets[0].ownerTags[0]='foreign';delete targets[0].serverId;targets[0].identity.name='other';targets.splice(1,1);catalog[0].name='expected';catalog[0]._id.$oid='4'.repeat(24);return response;}};
 const result=await k.preflightKomodoResources(client,targets,catalog,5000);
 assert.deepEqual(calls,[['GetStack',{stack:'fixture'}],['GetDeployment',{deployment:oid}]]);
 assert.deepEqual(result.map(x=>x.status),['conflict','conflict']);assert.equal(result[0].target.identity.name,'fixture');assert.deepEqual(result[0].target.ownerTags,['expected']);assert.equal(result[0].target.serverId,server);
});

test('resource preflight rejects sparse and accessor-backed declarations without executing getters',async()=>{
 let reads=0,getters=0;const client={async read(){reads++;return response;}};
 const array=[];Object.defineProperty(array,'0',{enumerable:true,get(){getters++;return {};}});
 for(const list of [Array(1),array])await assert.rejects(k.preflightKomodoResources(client,list,[],5000));
 const tags=[];Object.defineProperty(tags,'0',{enumerable:true,get(){getters++;return 'foreign';}});
 const t={kind:'Stack',identity:{name:'fixture'}};
 for(const extra of [{ownerTags:tags},{ownerTags:Array(1)},{serverId:[server]}])assert.equal((await k.preflightKomodoResources(client,[{...t,...extra}],[],5000))[0].status,'unverifiable');
 assert.equal(getters,0);assert.equal(reads,0);
 const badCatalog=[{get name(){getters++;return 'foreign';},_id:{$oid:tagId}}];
 assert.equal((await k.preflightKomodoResources(client,[{...t,ownerTags:['foreign']}],badCatalog,5000))[0].status,'unverifiable');assert.equal(getters,0);
 assert.equal((await k.preflightKomodoResources(client,[t],badCatalog,5000))[0].status,'identity-only');
 const absent={read:async()=>{throw {status:500,result:{error:'Did not find any Stack matching fixture'}};}};
 assert.equal((await k.preflightKomodoResources(absent,[{...t,ownerTags:['foreign']}],badCatalog,5000))[0].status,'absent');
});

test('exact GitHub file reads keep the original authentication, transport and response budget',async()=>{
 const commit='a'.repeat(40),tree='b'.repeat(40),data=Buffer.from('fixture\n');
 const blob=createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');let requests=0;
 const opts={token:'original-synthetic',timeoutMs:5000,maxResponseBytes:4096,fetch:async(url,init)=>{
  requests++;assert.equal(init.headers.Authorization,'Bearer original-synthetic');assert.equal(init.redirect,'error');
  // Changes made after the first network request must not affect later requests.
  opts.token='other-synthetic';opts.maxResponseBytes=1;opts.timeoutMs=1;opts.fetch=async()=>{assert.fail('Replacement transport must not be invoked');};
  if(url.endsWith('/commits/'+commit))return Response.json({sha:commit,tree:{sha:tree}});
  if(url.endsWith('/trees/'+tree))return Response.json({sha:tree,truncated:false,tree:[{path:'file',sha:blob,mode:'100644',type:'blob',size:data.length}]});
  if(url.endsWith('/blobs/'+blob))return Response.json({sha:blob,size:data.length,encoding:'base64',content:data.toString('base64')});
  assert.fail('Unexpected request');
 }};
 assert.equal(await k.readGitHubFileAtCommit('example/fixture',commit,'file',opts),'fixture\n');assert.equal(requests,3);
});

test('remote atomic writing retains the initially authorized owners through asynchronous hashing',async()=>{
 const owners=[0,1000];let calls=0;
 const result=k.writeRemoteFileAtomic(async(exe,args,opts)=>{calls++;assert.equal(exe,'sh');assert.equal(args[6],'0 1000');assert.equal(opts.stdin,'fixture');return {code:0,stdout:'',stderr:''};},{path:'/fixture/settings',contents:'fixture',mode:0o600,owners,trustedAcl:true,timeoutMs:5000});
 owners.splice(0,2,9999);await result;assert.equal(calls,1);
});
