import {gitFixtureRunner} from './git-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,stat,mkdir,symlink,link,chmod,rm,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import * as k from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const run=localCommandRunner({maxOutputBytes:1048576});
const owners=[...new Set([0,process.getuid(),(await stat(homedir())).uid])];
const oid='1'.repeat(24), server='2'.repeat(24),tag='3'.repeat(24),idA='a'.repeat(64),idB='b'.repeat(64),image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
const ok=(stdout='')=>({code:0,stdout,stderr:''});
const gitSha=bytes=>createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const commit='1'.repeat(40),tree='2'.repeat(40),nested='3'.repeat(40),repo='owner/repository';
function githubFixture({data=Buffer.from('hello 🐍\n'),mode='100644',badBlob=false,truncated=false,denied=false,branchMoved=false}={}){
 const sha=gitSha(data),calls=[];
 const fetch=async(url,opts)=>{calls.push(url);assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer synthetic');assert.ok(url.startsWith('https://api.github.com/repos/'+repo+'/git/'));let result;
  if(denied)return new Response('denied',{status:403});
  const path=url.split('/git/')[1];
  if(path==='ref/heads/release/one')result={ref:'refs/heads/release/one',object:{type:'commit',sha:branchMoved?'9'.repeat(40):commit}};
  else if(path==='commits/'+commit)result={sha:commit,tree:{sha:tree}};
  else if(path==='trees/'+tree)result={sha:tree,truncated:false,tree:[{path:'config',sha:nested,mode:'040000',type:'tree'}]};
  else if(path==='trees/'+nested)result={sha:nested,truncated,tree:[{path:'site.env',sha,mode,type:mode==='160000'?'commit':'blob',size:data.length}]};
  else if(path==='blobs/'+sha)result={sha,encoding:'base64',size:data.length,content:(badBlob?Buffer.alloc(data.length,65):data).toString('base64')};
  else throw new Error('unexpected fixture path');return Response.json(result);
 };return {options:{token:'synthetic',timeoutMs:5000,maxResponseBytes:1048576,fetch},calls};
}
test('approved GitHub branch, file, and complete subtree are exact-commit operations',async()=>{
 const f=githubFixture();assert.equal(await k.resolveGitHubBranch(repo,'release/one',f.options),commit);assert.equal(await k.readGitHubFileAtCommit(repo,commit,'config/site.env',f.options),'hello 🐍\n');assert.deepEqual(await k.listGitHubFilesAtCommit(repo,commit,'config',f.options),['config/site.env']);
 const moved=githubFixture({branchMoved:true});assert.equal(await k.readGitHubFileAtCommit(repo,commit,'config/site.env',moved.options),'hello 🐍\n');assert.ok(!moved.calls.some(x=>x.includes('/ref/')));
 const empty=githubFixture({data:Buffer.alloc(0)});assert.equal(await k.readGitHubFileAtCommit(repo,commit,'config/site.env',empty.options),'');
});
test('GitHub rejects corrupt, binary, unsafe, incomplete and denied reads',async()=>{
 for(const f of [githubFixture({badBlob:true}),githubFixture({data:Buffer.from([255])}),githubFixture({mode:'120000'}),githubFixture({mode:'160000'}),githubFixture({truncated:true}),githubFixture({denied:true})])await assert.rejects(k.readGitHubFileAtCommit(repo,commit,'config/site.env',f.options));
 await assert.rejects(k.listGitHubFilesAtCommit(repo,commit,'',githubFixture({truncated:true}).options));await assert.rejects(k.listGitHubFilesAtCommit(repo,commit,'',githubFixture({mode:'120000'}).options));
 const f=githubFixture();await assert.rejects(k.readGitHubFileAtCommit(repo,commit,'../x',f.options));assert.equal(f.calls.length,0);
 await assert.rejects(k.readGitHubFileAtCommit(repo,commit,'config/site.env',{...f.options,maxResponseBytes:20}),/limit/);
});
test('Compose selection checks numeric versions, no explicit fallback, and both effective legacy settings',async()=>{
 const calls=[];const runner=async(exe,args)=>{calls.push([exe,...args]);return ok(exe==='docker'?'1.29.2\n':'5.6.1\n');};const base={mode:'auto',minimumVersion:'2.0.0',timeoutMs:5000};
 assert.deepEqual(await k.chooseCompatibleCompose(runner,base),['docker-compose']);assert.equal(calls.length,2);calls.length=0;
 await assert.rejects(k.chooseCompatibleCompose(runner,{...base,mode:'plugin'}));assert.equal(calls.length,1);calls.length=0;
 assert.deepEqual(await k.chooseCompatibleCompose(runner,{...base,respectPeriphery:true,legacyCompose:true}),['docker-compose']);assert.equal(calls.length,1);calls.length=0;
 await assert.rejects(k.chooseCompatibleCompose(runner,{...base,mode:'standalone',respectPeriphery:true,legacyCompose:false}),/conflicts/);await assert.rejects(k.chooseCompatibleCompose(runner,{...base,respectPeriphery:true}),/required/);assert.equal(calls.length,0);
 await assert.rejects(k.chooseCompatibleCompose(async()=>ok('garbage'),base));assert.deepEqual(await k.chooseCompatibleCompose(async()=>ok('v5.6.1+build'),{...base,respectPeriphery:true,legacyCompose:false}),['docker','compose']);
});
test('remote atomic publication uses exact destinations, permissions, and create-only race protection',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-atomic-'));try{const path=join(dir,'settings');const opts={path,contents:'🐍\r\n\n',mode:0o600,owners,trustedAcl:true,timeoutMs:10000};await k.writeRemoteFileAtomic(run,opts);assert.equal(await readFile(path,'utf8'),opts.contents);assert.equal((await stat(path)).mode&0o777,0o600);await assert.rejects(k.writeRemoteFileAtomic(run,opts));await k.writeRemoteFileAtomic(run,{...opts,replace:true,contents:''});assert.equal(await readFile(path,'utf8'),'');
  await mkdir(join(dir,'existing'));for(const replace of [false,true])await assert.rejects(k.writeRemoteFileAtomic(run,{...opts,path:join(dir,'existing'),replace}));assert.deepEqual(await readdir(join(dir,'existing')),[]);
  await symlink(path,join(dir,'link'));await assert.rejects(k.writeRemoteFileAtomic(run,{...opts,path:join(dir,'link'),replace:true}));
  const race=join(dir,'race');const results=await Promise.allSettled(['one','two'].map(contents=>k.writeRemoteFileAtomic(run,{...opts,path:race,contents})));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.ok(['one','two'].includes(await readFile(race,'utf8')));assert.ok(!(await readdir(dir)).some(x=>x.startsWith('.toolkit-write.')));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('enhanced redaction sanitizes common assignments, multiline keys and progress without changing legacy redact',()=>{
 const source='PASSWORD=synthetic-one\n{"api_key":"synthetic-two\\\"quoted"}\nclient-secret: |\n  synthetic-three\n  synthetic-four\nAuthorization: Basic synthetic-five\n-----BEGIN PRIVATE KEY-----\nsynthetic-six\n-----END PRIVATE KEY-----\nbenign text';const result=k.redactDiagnostic(source);for(const v of ['synthetic-one','synthetic-two','synthetic-three','synthetic-four','synthetic-five','synthetic-six'])assert.ok(!result.includes(v),v);assert.ok(result.includes('benign text'));assert.equal(k.redact('PASSWORD=synthetic-one'),'PASSWORD=synthetic-one');assert.equal(k.diagnosticText('PASSWORD=abcdefghij',12).includes('abc'),false);assert.match(k.formatProgress('verify','complete',123.9),/123 ms/);
});
test('same configuration validators apply to forms, files, generated artifacts and custom definitions',async()=>{
 const fields=[['url','https://example.test/x','not url'],['hostname','example.test','bad host'],['ip','2001:db8::1','999.1.2.3'],['path','/data/config','/data/../x'],['docker-network','example_net','bad net'],['cidr','2001:db8::/64','2001:db8::1/64']];
 for(const [name,good,bad] of fields){const s={version:1,fields:[{key:'VALUE',type:'string',required:true,validators:[name]}]};assert.equal(k.validateConfiguration(s,{VALUE:good}).VALUE,good);assert.throws(()=>k.validateConfiguration(s,{VALUE:bad}));}
 const schema={version:1,fields:[{key:'VALUE',type:'string',validators:['hostname','local-only']}]};const validators={'local-only':v=>v.endsWith('.local')};assert.throws(()=>k.validateSchema(schema));assert.throws(()=>k.validateConfiguration(schema,{VALUE:'example.test'},validators));assert.equal(k.formatConfigurationFile('env',schema,'VALUE=old.local\n',{VALUE:'new.local'},validators),'VALUE=new.local\n');
 const manifest={version:1,application:'sample',configuration:{path:'settings.json',format:'json',schema},form:{schemaOutput:'form.json'},variable:{name:'SAMPLE',fields:{name:'VALUE'}}};const g=await k.generateIntegration(manifest,async()=>'{"VALUE":"new.local"}',undefined,{validators});assert.equal(g.variable.value,'{"name":"new.local"}');assert.deepEqual(JSON.parse(g.files['form.json']),schema);
 const prompts=[];const replies=['bad host','new.local'];const form=await k.collectConfiguration(schema,{VALUE:'invalid'},{async prompt(p){prompts.push(p);return {kind:'value',value:replies.shift()};}},{timeoutMs:2000,validators});assert.equal(form.VALUE,'new.local');assert.equal(prompts.length,2);assert.equal(prompts[0].error,'Existing value is invalid');
 let called=false;await assert.rejects(k.collectConfiguration({version:1,fields:[{key:'VALUE',type:'string',validators:['hostname'],default:'bad host'}]},{},{async prompt(){called=true;}},{timeoutMs:2000}));assert.equal(called,false);
 assert.equal(JSON.parse(k.formatConfigurationFile('json',schema,'{}',{VALUE:'new.local'},validators)).VALUE,'new.local');assert.match(await k.formatStructuredConfigurationFile('toml',schema,'VALUE="old.local"\n',{VALUE:'new.local'},run,10000,undefined,validators),/new.local/);
});
function netFixture({bad=false,empty=false,changed=false,wrongDaemon=false}={}){let lists=0;const calls=[];const inspect=(id,name,driver,config)=>({Id:id,Name:name,Driver:driver,Internal:false,EnableIPv6:true,Attachable:false,IPAM:{Config:config}});const a=inspect(idA,'bridge1',bad?'unknown':'bridge',[{Subnet:'10.0.0.0/24',Gateway:'10.0.0.1'},{Subnet:'2001:db8::/64',Gateway:'2001:db8::1'}]);const b=inspect(idB,'none','null',null);return {calls,runner:async(exe,args)=>{calls.push([exe,...args]);assert.equal(exe,'docker');if(args[0]==='info')return ok(wrongDaemon?'wrong':'daemon');if(args[1]==='ls'){lists++;return ok(empty?'':changed&&lists>1?idA:idA+'\n'+idB+'\n');}if(args[1]==='inspect')return ok(JSON.stringify([args[2]===idB?b:a]));throw new Error('Unexpected request');}};}
test('fresh network evidence validates reuse, overlaps, exact exclusions and incomplete or changed enumerations',async()=>{
 const f=netFixture();const opts={expectedDaemonId:'daemon',timeoutMs:5000};const evidence=await k.verifyDockerNetwork(f.runner,{...opts,network:'bridge1',expect:{driver:'bridge',subnets:['2001:db8::/64','10.0.0.0/24']}});assert.equal(evidence.id,idA);assert.equal(evidence.gateways.length,2);
 const proposed=['10.0.0.128/25','2001:db8::/80','192.0.2.0/24'];assert.equal((await k.findDockerNetworkConflicts(f.runner,{...opts,proposed})).length,2);assert.deepEqual(await k.findDockerNetworkConflicts(f.runner,{...opts,proposed,exclude:[{id:idA,expect:{driver:'bridge'}}]}),[]);assert.ok(f.calls.every(x=>x[0]==='docker'));
 for(const bad of [netFixture({bad:true}),netFixture({empty:true}),netFixture({changed:true}),netFixture({wrongDaemon:true})])await assert.rejects(k.findDockerNetworkConflicts(bad.runner,{...opts,proposed}));await assert.rejects(k.findDockerNetworkConflicts(f.runner,{...opts,proposed,exclude:[{id:idA,expect:{internal:true}}]}));
});
test('Git metadata preflight is filesystem-only and rejects links, permissions, external references and unverifiable ACLs',async()=>{
 const run=gitFixtureRunner;
 const dir=await mkdtemp(join(homedir(),'toolkit-git-'));try{await k.command(run,'git',['init','--quiet',dir],10000);const calls=[];const tracked=(exe,args,options)=>{calls.push(exe);return run(exe,args,options);};const opts={checkout:dir,owners,trustedAcl:true,maxEntries:1000,timeoutMs:10000};await k.validateGitMetadata(tracked,opts);assert.ok(!calls.includes('git'));
 const overridden=(exe,args,options)=>run('env',['GIT_PAGER=cat',exe,...args],options);
 await assert.rejects(k.validateGitMetadata(overridden,opts),/Host command failed/);
 const config=join(dir,'.git','config');const original=await readFile(config,'utf8');await writeFile(config,original+'\n[include]\n path = /outside\n');await assert.rejects(k.validateGitMetadata(tracked,opts));await writeFile(config,original);await symlink(config,join(dir,'.git','unsafe'));await assert.rejects(k.validateGitMetadata(tracked,opts));await rm(join(dir,'.git','unsafe'));await chmod(config,0o666);await assert.rejects(k.validateGitMetadata(tracked,opts));await chmod(config,0o644);
 await assert.rejects(k.validateGitMetadata(tracked,{...opts,maxEntries:1}));await assert.rejects(k.validateGitMetadata(tracked,{...opts,trustedAcl:false}));assert.ok(!calls.includes('git'));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('diagnostics report all missing tools without mutation or unsolicited logging',async()=>{
 assert.deepEqual(await k.missingHostTools(run,['sh','toolkit-no-tool-a','toolkit-no-tool-b'],10000),['toolkit-no-tool-a','toolkit-no-tool-b']);
});
test('resource preflight uses six native exact Get calls, distinguishes ownership, denial, and absence',async()=>{
 const keys={Stack:'stack',Deployment:'deployment',Action:'action',Procedure:'procedure',Repo:'repo',ResourceSync:'sync'};const calls=[];const client={async read(type,params){calls.push([type,params]);return {_id:{$oid:oid},name:'fixture',config:{server_id:server},tags:[tag]};}};const catalog=[{_id:{$oid:tag},name:'owner'}];const targets=Object.keys(keys).map(kind=>({kind,identity:{name:'fixture'},ownerTags:['owner']}));const results=await k.preflightKomodoResources(client,targets,catalog,5000);assert.ok(results.every(r=>r.status==='owned'));for(const [i,kind] of Object.keys(keys).entries())assert.deepEqual(calls[i],['Get'+kind,{[keys[kind]]:'fixture'}]);assert.equal((await k.preflightKomodoResources(client,[{kind:'Action',identity:{id:oid}}],catalog,5000))[0].status,'identity-only');assert.equal((await k.preflightKomodoResources(client,[{kind:'Stack',identity:{name:'fixture'},ownerTags:['other']}],catalog,5000))[0].status,'conflict');
 const t={kind:'Stack',identity:{name:'fixture'}};assert.equal((await k.preflightKomodoResources({read:async()=>{throw {status:500,result:{error:'Did not find any Stack matching fixture'}};}},[t],catalog,5000))[0].status,'absent');assert.equal((await k.preflightKomodoResources({read:async()=>{throw {status:403,result:{error:'Did not find any Stack matching fixture'}};}},[t],catalog,5000))[0].status,'unverifiable');assert.equal((await k.preflightKomodoResources(client,[{kind:'Action',identity:{name:'fixture'},serverId:server}],catalog,5000))[0].status,'unverifiable');
});
function pullFixture({ref=image,wrongDaemon=false,wrongDigest=false,swarm=false,built=false,wrongUpdate=false,changed=false}={}){let count=0;const calls=[];const update={_id:{$oid:'4'.repeat(24)},operation:'PullDeployment',target:{type:'Deployment',id:wrongUpdate?server:oid},status:'Complete',success:true,logs:[]};const client={async read(type,params){calls.push(type);if(type==='GetServer')return {_id:{$oid:server},name:'host',config:{enabled:true,address:'fixture'}};if(type==='GetDeployment')return {_id:{$oid:oid},name:'fixture',config:{server_id:server,swarm_id:swarm?oid:'',image:{type:built?'Build':'Image',params:{image:ref}},image_registry_account:changed&&++count>1?'changed':'account'}};if(type==='GetUpdate')return update;throw new Error('unexpected read');},async execute(type,params){calls.push(type);assert.deepEqual(params,{deployment:oid});return {...update,status:'InProgress'};}};const runner=async(exe,args)=>{calls.push(args[0]);if(args[0]==='info')return ok(wrongDaemon?'wrong':'daemon');if(args[0]==='image')return ok(JSON.stringify([{RepoDigests:wrongDigest?[]:[ref],Id:ref}]));throw new Error('Unexpected host operation');};return {client,runner,calls,opts:{deployment:{name:'fixture'},serverId:server,image:ref,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:5000,intervalMs:1}};}
test('native image pull verifies deployment, daemon and Update target, then live repository digest exactly once',async()=>{
 const f=pullFixture();assert.equal((await k.pullDeploymentImageVerified(f.client,f.runner,f.opts)).success,true);assert.equal(f.calls.filter(x=>x==='PullDeployment').length,1);assert.ok(f.calls.includes('GetUpdate'));for(const f of [pullFixture({wrongDaemon:true}),pullFixture({swarm:true}),pullFixture({built:true}),pullFixture({ref:'localhost:5000/example@sha256:'+'c'.repeat(64)})]){await assert.rejects(k.pullDeploymentImageVerified(f.client,f.runner,f.opts));assert.ok(!f.calls.includes('PullDeployment'));}
 for(const f of [pullFixture({wrongDigest:true}),pullFixture({wrongUpdate:true}),pullFixture({changed:true})]){await assert.rejects(k.pullDeploymentImageVerified(f.client,f.runner,f.opts));assert.equal(f.calls.filter(x=>x==='PullDeployment').length,1);}
});
test('utility staging uses bounded archive and real extraction code on isolated synthetic Docker endpoint',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-stage-test-'));const old=process.env.PATH;try{
  const bin=join(dir,'bin');await mkdir(bin);const fake=join(bin,'docker');const output=join(dir,'container-input');const payload='z'.repeat(40000)+'🐍';await writeFile(join(dir,'large'),payload);await writeFile(join(dir,'small'),'literal');
  // Fake Docker is only a test transport: the real archive arrives via stdin and runs the exact Python extractor against a separate private destination.
  await writeFile(fake,`#!/usr/bin/env python3\nimport sys,os\na=sys.argv[1:]\nassert '--network=none' in a and '--read-only' in a and '--pull=never' in a and '--user=65532:65532' in a and '--mount' not in a\ni=a.index('python3'); code=a[i+2].replace('/work/input',${JSON.stringify(output)})\nos.execvp('python3',['python3','-c',code,*a[i+3:]])\n`,{mode:0o700});process.env.PATH=bin+':'+old;
  const opts={image,files:[{source:join(dir,'large'),destination:'config/large'},{source:join(dir,'small'),destination:'small'}],argv:['sh','-c','cat small; wc -c < config/large'],owners,trustedAcl:true,maxBytes:100000,timeoutMs:10000};assert.equal(await k.runUtilityWithFiles(run,opts),'literal40004\n');assert.equal(await readFile(join(output,'config','large'),'utf8'),payload);assert.equal(await readFile(join(output,'small'),'utf8'),'literal');
  let called=false;await assert.rejects(k.runUtilityWithFiles(async()=>{called=true;return ok();},{...opts,files:[opts.files[0],{source:opts.files[1].source,destination:'config'}]}));assert.equal(called,false);await assert.rejects(k.runUtilityWithFiles(run,{...opts,maxBytes:10}));await link(join(dir,'small'),join(dir,'hard'));await assert.rejects(k.runUtilityWithFiles(run,{...opts,files:[{source:join(dir,'small'),destination:'small'}]}));
 }finally{process.env.PATH=old;await rm(dir,{recursive:true,force:true});}
});
