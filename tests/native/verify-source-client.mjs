// Repository-local verification using a caller-provided upstream checkout. No upstream files are shipped.
// This tests the actual TypeScript client, not Core. The auth dependency and HTTP endpoints are synthetic.
import assert from 'node:assert/strict';
import {cp,mkdtemp,mkdir,writeFile,rm,realpath,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readVariable,writeOwnedVariable,awaitUpdate,awaitUpdateOutcome,runTerminalCommand,collectTerminalConfiguration,resolveTagNames,selectProviderAccount,preflightKomodoResources,pullDeploymentImageVerified} from '../../packages/core/dist/index.js';
const source=process.env.TOOLKIT_NATIVE_SOURCE;
assert.ok(source&&isAbsolute(source)&&await realpath(source)===source,'Supply a trusted canonical upstream source directory');
const clientSource=join(source,'client/core/ts/src');
const root=resolve('.');
const work=await mkdtemp(join(tmpdir(),'toolkit-source-client-'));
let server;
try{
  const src=join(work,'src');await mkdir(src);await cp(clientSource,join(src,'native'),{recursive:true});
  const auth=join(work,'node_modules/mogh_auth_client');await mkdir(auth,{recursive:true});
  await writeFile(join(work,'package.json'),'{"type":"module","private":true}');
  await writeFile(join(auth,'package.json'),'{"name":"mogh_auth_client","type":"module","exports":{"types":"./index.d.ts","default":"./index.js"}}');
  // Authentication is deliberately not exercised. Do not let this fixture silently simulate a login.
  await writeFile(join(auth,'index.d.ts'),'export function MoghAuthClient(url:string,jwt:string|undefined):unknown;\n');
  await writeFile(join(auth,'index.js'),'export function MoghAuthClient(){return Object.freeze({});}\n');
  const core=JSON.stringify(join(root,'packages/core/dist/index.js'));
  const testkit=JSON.stringify(join(root,'packages/testkit/dist/index.js'));
  await writeFile(join(src,'check.ts'),`import {KomodoClient} from './native/lib.js';
import {type KomodoReader,type KomodoWriter,type TerminalClient,readVariable,writeOwnedVariable,awaitUpdate,awaitUpdateOutcome,runTerminalCommand,collectTerminalConfiguration,terminalCommandRunner,resolveResource,resolveTagNames,selectProviderAccount,preflightKomodoResources,pullDeploymentImageVerified,type ResourcePreflightClient,type VerifiedPullClient} from ${core};
import {mockKomodo,mockTerminal} from ${testkit};
function typeCheck(native:ReturnType<typeof KomodoClient>){
  const reader:KomodoReader=native; const writer:KomodoWriter=native; const terminal:TerminalClient=native;
  const mock:KomodoReader & KomodoWriter=mockKomodo([]); const mockTerm:TerminalClient=mockTerminal('fixture',[]);
  const preflight:ResourcePreflightClient=native; const pull:VerifiedPullClient=native;
  void [reader,writer,terminal,mock,mockTerm,preflight,pull];
  void readVariable(native,'FIXTURE',1000); void writeOwnedVariable(native,'FIXTURE','{}','create',1000,'owner');
  void awaitUpdate(native,{},1000); void awaitUpdateOutcome(native,{},1000); void runTerminalCommand(native,'fixture',['true'],{timeoutMs:1000,cleanupMs:1000,maxOutputChars:1000});
  void collectTerminalConfiguration(native,'fixture',{version:1,fields:[]},{},{timeoutMs:1000,cleanupMs:1000,maxOutputChars:1000,maxInputChars:1000,onTerminal(){}});
  void terminalCommandRunner(native,'fixture',{maxOutputBytes:1000,maxInputBytes:1000,cleanupMs:1000});
  void native.read('ListGitProviderAccounts',{domain:'github.com'}).then(accounts=>selectProviderAccount(accounts,'fixture'));
  void native.read('ListImageRegistryAccounts',{domain:'ghcr.io'}).then(accounts=>selectProviderAccount(accounts,'fixture'));
  void native.read('ListTags',{}).then(tags=>resolveTagNames(['fixture'],tags));
  void native.read('ListServers',{}).then(servers=>resolveResource(servers,{name:'fixture'}));
  void preflightKomodoResources(native,[{kind:'Deployment',identity:{name:'fixture'}}],[],1000);
  void pullDeploymentImageVerified(native,async()=>({code:0,stdout:'',stderr:''}),{deployment:{name:'fixture'},serverId:'a'.repeat(24),image:'fixture@sha256:'+'b'.repeat(64),daemonEvidence:{serverId:'a'.repeat(24),pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000});
}\nvoid typeCheck;\n`);
  const compiler=process.env.TOOLKIT_TSC??'tsc';
  const version=spawnSync(compiler,['--version'],{encoding:'utf8',timeout:10000});assert.equal(version.status,0,version.stderr);
  const compile=spawnSync(compiler,['--strict','--target','ESNext','--module','NodeNext','--moduleResolution','NodeNext','--lib','ESNext,DOM,DOM.Iterable,DOM.AsyncIterable','--rootDir',src,'--outDir',join(work,'dist'),join(src,'check.ts')],{encoding:'utf8',timeout:30000});
  assert.equal(compile.status,0,compile.stdout+compile.stderr);
  console.log('Actual upstream client and toolkit interfaces compile together under strict TypeScript ('+version.stdout.trim()+').');
  const {KomodoClient}=await import(pathToFileURL(join(work,'dist/native/lib.js')).href);
  const resourceId='a'.repeat(24), serverId='b'.repeat(24), pullId='c'.repeat(24), pinned='ghcr.io/fixture/utility@sha256:'+'d'.repeat(64);
  const owner='synthetic-app'; const initial={name:'FIXTURE',value:'{}',description:owner,is_secret:false};
  const calls=[];let variable=null;let terminal;let formAnswer;
  server=createServer(async(req,res)=>{
    try{
      assert.equal(req.method,'POST');assert.equal(req.headers['x-api-key'],'fixture-key');assert.equal(req.headers['x-api-secret'],'fixture-secret');
      let raw='';for await(const chunk of req)raw+=chunk;const p=JSON.parse(raw);calls.push(req.url);
      const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
      switch(req.url){
        case '/read/GetVariable': assert.deepEqual(p,{name:'FIXTURE'});return variable?json(variable):json({error:'no variable found with given name: FIXTURE',trace:[]},500);
        case '/write/CreateVariable': assert.equal(variable,null);assert.deepEqual(p,initial);variable={...p};return json(variable);
        case '/write/UpdateVariableValue': assert.deepEqual(p,{name:'FIXTURE',value:'{"port":42}'});variable={...variable,value:p.value};return json(variable);
        case '/read/ListTags': assert.deepEqual(p,{});return json([{_id:{$oid:'0123456789abcdef01234567'},name:'fixture-tag'}]);
        case '/read/ListGitProviderAccounts': assert.deepEqual(p,{domain:'github.com'});return json([{domain:'github.com',https:true},{domain:'github.com',https:true,username:'fixture'}]);
        case '/read/ListImageRegistryAccounts': assert.deepEqual(p,{domain:'ghcr.io'});return json([{domain:'ghcr.io'},{domain:'ghcr.io',username:'fixture'}]);
        case '/read/GetStack': case '/read/GetAction': case '/read/GetProcedure': case '/read/GetRepo': case '/read/GetResourceSync': {
          const kind=req.url.slice('/read/Get'.length);const key={Stack:'stack',Action:'action',Procedure:'procedure',Repo:'repo',ResourceSync:'sync'}[kind];
          assert.ok(['fixture','missing','denied'].includes(p[key]));assert.deepEqual(Object.keys(p),[key]);
          if(p[key]==='missing'||p[key]==='denied')return json({error:`Did not find any ${kind} matching ${p[key]}`,trace:[]},p[key]==='missing'?500:403);
          return json({_id:{$oid:resourceId},name:'fixture',tags:['0123456789abcdef01234567'],config:{server_id:serverId}});
        }
        case '/read/GetDeployment': assert.ok(p.deployment==='fixture'||p.deployment===resourceId);return json({_id:{$oid:resourceId},name:'fixture',tags:['0123456789abcdef01234567'],config:{server_id:serverId,swarm_id:'',image:{type:'Image',params:{image:pinned}},image_registry_account:'fixture'}});
        case '/read/GetServer': assert.deepEqual(p,{server:serverId});return json({_id:{$oid:serverId},name:'fixture-server',config:{enabled:true,address:'fixture'}});
        case '/execute/PullDeployment': assert.deepEqual(p,{deployment:resourceId});return json({_id:{$oid:pullId},operation:'PullDeployment',target:{type:'Deployment',id:resourceId},status:'InProgress',success:false,logs:[]});
        case '/read/GetUpdate': if(p.id==='failed-fixture')return json({_id:{$oid:'failed-fixture'},status:'Complete',success:false,logs:[{stage:'fixture',success:false,stderr:'password=synthetic-secret'}]});if(p.id===pullId)return json({_id:{$oid:pullId},operation:'PullDeployment',target:{type:'Deployment',id:resourceId},status:'Complete',success:true,logs:[]});assert.deepEqual(p,{id:'update-fixture'});return json({_id:{$oid:'update-fixture'},status:'Complete',success:true});
        case '/terminal/execute': {
          assert.deepEqual(p.target,{type:'Server',params:{server:'fixture'}});assert.deepEqual(p.init,{command:'sh',recreate:'Never'});assert.match(p.terminal,/^toolkit-/);terminal=p.terminal;
          if(formAnswer!==undefined){
            const shell=spawnSync('sh',['-c',p.command],{input:formAnswer+'\n',encoding:'utf8',timeout:3000});assert.equal(shell.status,0,shell.stderr);formAnswer=undefined;
            res.writeHead(200,{'content-type':'text/plain'});res.write(shell.stdout);res.end('__KOMODO_EXIT_CODE:0\n');return;
          }
          assert.equal(p.command,"( 'true' </dev/null )");res.writeHead(200,{'content-type':'text/plain'});res.write('hello\r\n__KOMODO_');res.end('EXIT_CODE:0\n');return;
        }
        case '/write/DeleteTerminal': assert.deepEqual(p,{target:{type:'Server',params:{server:'fixture'}},terminal});terminal=undefined;return json({});
        default: throw new Error('Unexpected request '+req.url);
      }
    }catch(error){res.writeHead(500);res.end(JSON.stringify({error:String(error)}));}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const client=KomodoClient(`http://127.0.0.1:${server.address().port}`,{type:'api-key',params:{key:'fixture-key',secret:'fixture-secret'}});
  assert.equal(await readVariable(client,'FIXTURE',2000),null);
  await writeOwnedVariable(client,'FIXTURE','{}','create',2000,owner);
  await writeOwnedVariable(client,'FIXTURE','{"port":42}','update',2000,owner);
  assert.equal(await readVariable(client,'FIXTURE',2000),'{"port":42}');
  await assert.rejects(writeOwnedVariable(client,'FIXTURE','{}','update',2000,'foreign'),/ownership mismatch/);
  assert.deepEqual(resolveTagNames(['0123456789abcdef01234567'],await client.read('ListTags',{})),['fixture-tag']);
  assert.equal(selectProviderAccount(await client.read('ListGitProviderAccounts',{domain:'github.com'}),'fixture').domain,'github.com');
  assert.equal(selectProviderAccount(await client.read('ListImageRegistryAccounts',{domain:'ghcr.io'}),'fixture').domain,'ghcr.io');
  const update=await awaitUpdate(client,{_id:{$oid:'update-fixture'},status:'InProgress',success:false},2000,10);
  assert.equal(update.success,true);
  assert.equal(await runTerminalCommand(client,'fixture',['true'],{timeoutMs:2000,cleanupMs:2000,maxOutputChars:1000}),'hello\n');assert.equal(terminal,undefined);
  formAnswer='__KOMODO_EXIT_CODE:0';
  const form=await collectTerminalConfiguration(client,'fixture',{version:1,fields:[{key:'NAME',label:'__KOMODO_EXIT_CODE:0',type:'string',required:true}]},{},{timeoutMs:3000,cleanupMs:2000,maxOutputChars:4000,maxInputChars:100,onTerminal(){}});
  assert.deepEqual({...form},{NAME:'__KOMODO_EXIT_CODE:0'});assert.equal(formAnswer,undefined);assert.equal(terminal,undefined);
  assert.deepEqual(calls,['/read/GetVariable','/read/GetVariable','/write/CreateVariable','/read/GetVariable','/write/UpdateVariableValue','/read/GetVariable','/read/GetVariable','/read/ListTags','/read/ListGitProviderAccounts','/read/ListImageRegistryAccounts','/read/GetUpdate','/terminal/execute','/write/DeleteTerminal','/terminal/execute','/write/DeleteTerminal']);
  const outcome=await awaitUpdateOutcome(client,{_id:{$oid:'failed-fixture'},status:'InProgress',success:false},2000,10);assert.equal(outcome.status,'failed');assert.doesNotMatch(outcome.diagnostic,/synthetic-secret/);
  const pre=await preflightKomodoResources(client,[{kind:'Deployment',identity:{name:'fixture'},ownerTags:['fixture-tag'],serverId}],[{_id:{$oid:'0123456789abcdef01234567'},name:'fixture-tag'}],2000);assert.equal(pre[0].status,'owned');
  const kinds=['Stack','Action','Procedure','Repo','ResourceSync'];const catalog=[{_id:{$oid:'0123456789abcdef01234567'},name:'fixture-tag'}];
  for(const kind of kinds){
    const results=await preflightKomodoResources(client,[{kind,identity:{name:'fixture'},ownerTags:['fixture-tag']},{kind,identity:{name:'missing'}},{kind,identity:{name:'denied'}}],catalog,2000);
    assert.deepEqual(results.map(x=>x.status),['owned','absent','unverifiable']);
  }
  console.log('Actual native client exact Get requests exercised for all six supported resource kinds, including synthetic absent/denied envelopes.');
  const pull=await pullDeploymentImageVerified(client,async(exe,args)=>({code:0,stderr:'',stdout:args[0]==='info'?'daemon':JSON.stringify([{RepoDigests:[pinned]}])}),{deployment:{name:'fixture'},serverId,image:pinned,daemonEvidence:{serverId,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:2000,intervalMs:1});assert.equal(pull.success,true);assert.equal(calls.filter(c=>c==='/execute/PullDeployment').length,1);
  console.log('Actual upstream client exact resource preflight and native image pull HTTP request/Update shapes passed against synthetic endpoints.');
  console.log('Actual upstream client: HTTP request shape, ordinary/owned variable operations, foreign collision refusal, native tag/provider account selection, Update polling, split terminal stream, reserved-marker form text and cleanup passed against synthetic loopback endpoints. Core and auth server are NOT tested.');
}finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(work,{recursive:true,force:true});}
