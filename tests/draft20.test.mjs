import test from 'node:test';
import assert from 'node:assert/strict';
import * as k from '../packages/core/dist/index.js';
const ok=stdout=>({code:0,stdout,stderr:''});
const id='a'.repeat(64),server='2'.repeat(24),deployment='1'.repeat(24),image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
const network={Id:id,Name:'fixture-network',Driver:'bridge',Internal:false,EnableIPv6:false,Attachable:false,IPAM:{Driver:'default',Config:[{Subnet:'10.0.0.0/24',Gateway:'10.0.0.1'}]}};

test('network declarations fail before inspection for sparse arrays and non-data or inherited expectations',async()=>{
 let calls=0,accesses=0;const runner=async()=>{calls++;throw Error('Unexpected host call');};
 const opts={expectedDaemonId:'daemon',timeoutMs:1000};
 const getter=[];Object.defineProperty(getter,'0',{enumerable:true,get(){accesses++;throw Error('Subnet getter invoked');}});
 for(const proposed of [Array(1),getter,['10.0.0.0/24',,]])await assert.rejects(k.findDockerNetworkConflicts(runner,{...opts,proposed}));
 for(const expect of [Object.create({internal:true}),{get internal(){accesses++;throw Error('Expectation getter invoked');}},{subnets:Array(1)},{internal:'false'},{unknown:true}]){
  await assert.rejects(k.verifyDockerNetwork(runner,{...opts,network:id,expect}));
  await assert.rejects(k.findDockerNetworkConflicts(runner,{...opts,proposed:['10.0.0.0/24'],exclude:[{id,expect}]}));
 }
 await assert.rejects(k.findDockerNetworkConflicts(runner,{...opts,proposed:['10.0.0.0/24'],exclude:Array(1)}));
 assert.equal(calls,0);assert.equal(accesses,0);
});

test('network inspection uses the original validated request even if the caller mutates declarations during I/O',async()=>{
 const options={expectedDaemonId:'daemon',timeoutMs:1000,proposed:['10.0.0.128/25'],exclude:[]};
 const runner=async(exe,args)=>{assert.equal(exe,'docker');if(args[0]==='info'){options.proposed[0]='192.0.2.0/24';options.exclude.push({id,expect:{}});options.expectedDaemonId='other';return ok('daemon');}if(args[1]==='ls')return ok(id+'\n');if(args[1]==='inspect')return ok(JSON.stringify([network]));assert.fail('Unexpected mutation');};
 assert.deepEqual(await k.findDockerNetworkConflicts(runner,options),[{networkId:id,networkName:network.Name,proposed:'10.0.0.128/25',existing:'10.0.0.0/24'}]);
 const expected={internal:true};
 const changed=async(exe,args)=>{if(args[0]==='info'){expected.internal=false;return ok('daemon');}return ok(JSON.stringify([network]));};
 await assert.rejects(k.verifyDockerNetwork(changed,{network:id,expectedDaemonId:'daemon',timeoutMs:1000,expect:expected}),/property mismatch/);
});

function pullOptions(){return {deployment:{id:deployment},serverId:server,image,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000,intervalMs:1};}
test('verified pull rejects non-data daemon evidence and coerced image or server declarations before native calls',async()=>{
 let calls=0,accesses=0;const client={async read(){calls++;},async execute(){calls++;}};const runner=async()=>{calls++;};
 const evidence=pullOptions().daemonEvidence;
 const accessor={...evidence,get pullDaemonId(){accesses++;throw Error('Daemon evidence getter invoked');}};
 const coerced={toString(){accesses++;throw Error('Identity coercion invoked');}};
 for(const invalid of [{daemonEvidence:accessor},{daemonEvidence:Object.create(evidence)},{daemonEvidence:{...evidence,extra:true}},{image:coerced},{serverId:[server]}])await assert.rejects(k.pullDeploymentImageVerified(client,runner,{...pullOptions(),...invalid}));
 assert.equal(calls,0);assert.equal(accesses,0);
});

test('verified native pull requires a real ObjectId Update and retains the initially verified daemon identity',async()=>{
 for(const bad of [false,true]){
  const opts=pullOptions();let pulls=0;
  const client={async read(type){if(type==='GetDeployment'){opts.daemonEvidence.inspectionDaemonId='changed';return {_id:{$oid:deployment},name:'fixture',config:{server_id:server,swarm_id:'',image:{type:'Image',params:{image}},image_registry_account:'account'}};}if(type==='GetServer')return {_id:{$oid:server},name:'host',config:{enabled:true,address:'fixture'}};assert.fail('Unexpected read');},async execute(type,p){assert.equal(type,'PullDeployment');assert.deepEqual(p,{deployment});pulls++;return {_id:{$oid:bad?'not-native-id':'4'.repeat(24)},operation:type,target:{type:'Deployment',id:deployment},status:'Complete',success:true,logs:[]};}};
  const runner=async(exe,args)=>{if(args[0]==='info')return ok('daemon');if(args[0]==='image')return ok(JSON.stringify([{RepoDigests:[image]}]));assert.fail('Unexpected command');};
  if(bad)await assert.rejects(k.pullDeploymentImageVerified(client,runner,opts),/Update operation or target/);else assert.equal((await k.pullDeploymentImageVerified(client,runner,opts)).success,true);
  assert.equal(pulls,1);
 }
});

test('guarded variable writes share one deadline across ownership read and mutation wait',async()=>{
 const value={name:'FIXTURE',value:'{}',description:'owner',is_secret:false};let writes=0;
 // Each request individually fits the timeout, but both cannot fit the single operation budget.
 const client={async read(){await new Promise(r=>setTimeout(r,90));return value;},async write(){writes++;await new Promise(r=>setTimeout(r,90));return value;}};
 await assert.rejects(k.writeOwnedVariable(client,'FIXTURE','{}','update',150,'owner'),/timed out/);
 assert.equal(writes,1,'Do not retry a submitted mutation');
 const noCall={async read(){assert.fail('Invalid timeout must fail before read');}};
 await assert.rejects(k.writeOwnedVariable(noCall,'FIXTURE','{}','update',NaN,'owner'),/timeout/);
});
