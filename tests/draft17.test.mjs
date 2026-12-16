import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,stat,link,chmod,rm,readdir,mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import * as k from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const run=localCommandRunner({maxOutputBytes:1048576});
const owners=[...new Set([0,process.getuid(),(await stat(homedir())).uid])];
const ok=(stdout='')=>({code:0,stdout,stderr:''});
const id='a'.repeat(64), image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
const githubOpts={token:'synthetic-only',timeoutMs:1000,maxResponseBytes:1048576};
test('exact remote GitHub reads reject failed subtrees, wrong identities, invalid options and timeout without leaking credentials',async()=>{
 const sha='1'.repeat(40),tree='2'.repeat(40),sub='3'.repeat(40);let calls=0;
 const fetch=async(url)=>{calls++;if(url.endsWith('/commits/'+sha))return Response.json({sha,tree:{sha:tree}});if(url.endsWith('/trees/'+tree))return Response.json({sha:tree,truncated:false,tree:[{path:'nested',sha:sub,type:'tree',mode:'040000'}]});if(url.endsWith('/trees/'+sub))return new Response('synthetic-only',{status:403});throw new Error('synthetic-only');};
 await assert.rejects(k.listGitHubFilesAtCommit('owner/repo',sha,'',{...githubOpts,fetch}),e=>e.message.includes('403')&&!e.message.includes('synthetic-only'));assert.equal(calls,3);
 calls=0;for(const options of [{...githubOpts,timeoutMs:Infinity},{...githubOpts,token:42}])await assert.rejects(k.resolveGitHubBranch('owner/repo','main',{...options,fetch}));assert.equal(calls,0);
 await assert.rejects(k.resolveGitHubBranch('owner/repo','main',{...githubOpts,fetch:async()=>Response.json({ref:'refs/heads/wrong',object:{type:'commit',sha}})}),/identity/);
 await assert.rejects(k.resolveGitHubBranch('owner/repo','main',{...githubOpts,timeoutMs:30,fetch:async()=>new Promise(()=>{})}),/timed out/);
});
test('remote atomic writer refuses altered stdin and unavailable publication without changing original or retaining a temporary file',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-atomic17-'));try{const path=join(dir,'settings');await writeFile(path,'old',{mode:0o600});const opts={path,contents:'new',mode:0o600,owners,trustedAcl:true,timeoutMs:5000,replace:true};
 await assert.rejects(k.writeRemoteFileAtomic((exe,args,o)=>run(exe,args,{...o,stdin:'bad'}),opts),/exit 28/);assert.equal(await readFile(path,'utf8'),'old');
 await assert.rejects(k.writeRemoteFileAtomic((exe,args,o)=>run(exe,args.map(a=>a.replace('mv -T -- "$file" "$p"','false')),o),opts));assert.equal(await readFile(path,'utf8'),'old');assert.deepEqual(await readdir(dir),['settings']);
 await assert.rejects(k.writeRemoteFileAtomic(async()=>({code:125,stdout:'',stderr:'TOOLKIT_FILE_CLEANUP_FAILED:28\n'}),opts),/exit 28; temporary file cleanup failed/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('new diagnostic sanitizer handles multiline env and YAML blank lines, partial quoted JSON and explicit literals',()=>{
 const raw='PASSWORD="alpha-17\nbeta-17"\nrefresh_token: |2-\n  gamma-17\n\n  delta-17\nbenign: yes\n{"api_key":"epsilon-17,zeta-17';
 const sanitized=k.redactDiagnostic(raw,['explicit-17']);for(const x of ['alpha','beta','gamma','delta','epsilon','zeta'])assert.ok(!sanitized.includes(x+'-17'),sanitized);assert.ok(sanitized.includes('benign: yes'));assert.equal(k.redactDiagnostic('literal explicit-17',['explicit-17']),'literal [REDACTED]');
});
test('selected validators reject invalid Unicode and skip optional/inactive fields consistently',async()=>{
 const schema={version:1,fields:[{key:'ENABLE',type:'boolean',default:false},{key:'HOST',type:'string',validators:['hostname'],required:true,when:{key:'ENABLE',equals:true}},{key:'PATH',type:'string',validators:['path']}]};
 assert.deepEqual({...k.validateConfiguration(schema,{ENABLE:false,HOST:'bad host'})},{ENABLE:false});assert.throws(()=>k.validateConfiguration(schema,{ENABLE:true,HOST:'bad host'}));assert.throws(()=>k.validateConfiguration(schema,{PATH:'/tmp/\ud800'}));
 const prompts=[];const result=await k.collectConfiguration(schema,{}, {async prompt(p){prompts.push(p.field.key);return {kind:p.field.key==='ENABLE'?'default':'skip'};}},{timeoutMs:1000});assert.deepEqual({...result},{ENABLE:false});assert.deepEqual(prompts,['ENABLE','PATH']);
 const s={version:1,fields:[{key:'VALUE',type:'string',validators:['custom']}]};assert.throws(()=>k.validateConfiguration(s,{VALUE:'x'},{custom(){throw new Error('private synthetic credential');}}),e=>!e.message.includes('private synthetic credential'));
});
test('fresh network evidence refuses wrong gateway, unknown IPAM driver, duplicate IDs and disappearance',async()=>{
 const options={proposed:['10.0.0.0/24'],expectedDaemonId:'daemon',timeoutMs:1000};
 const fixture=(change)=>async(exe,args)=>{assert.equal(exe,'docker');if(args[0]==='info')return ok('daemon');if(args[1]==='ls')return ok(change==='duplicate'?id+'\n'+id:id);if(args[1]==='inspect'){if(change==='disappeared')return {code:1,stdout:'',stderr:'synthetic'};return ok(JSON.stringify([{Id:id,Name:'bridge1',Driver:'bridge',Internal:false,EnableIPv6:false,Attachable:false,IPAM:{Driver:change==='ipam'?'external':'default',Config:[{Subnet:'10.0.0.0/24',Gateway:change==='gateway'?'10.1.0.1':'10.0.0.1'}]}}]));}throw Error('Unexpected mutation');};
 assert.equal((await k.findDockerNetworkConflicts(fixture('ok'),options)).length,1);for(const change of ['gateway','ipam','duplicate','disappeared'])await assert.rejects(k.findDockerNetworkConflicts(fixture(change),options));
});
test('Git metadata is inspected before config reads and rejects hard links, external alternates, and wrong metadata types',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-git17-'));try{await k.command(run,'git',['init','--quiet',dir],5000);const opts={checkout:dir,owners,trustedAcl:true,maxEntries:1000,timeoutMs:5000};const calls=[];const track=(exe,args,o)=>{calls.push([exe,...args]);return run(exe,args,o);};const config=join(dir,'.git/config');
 await link(config,join(dir,'external'));await assert.rejects(k.validateGitMetadata(track,opts),/Unsafe Git metadata/);assert.ok(!calls.some(c=>c[0]==='sh'&&c.join(' ').includes('awk')));await rm(join(dir,'external'));calls.length=0;
 await mkdir(join(dir,'.git/objects/info'),{recursive:true});await writeFile(join(dir,'.git/objects/info/alternates'),'/outside\n');await assert.rejects(k.validateGitMetadata(track,opts),/External Git/);await rm(join(dir,'.git/objects/info/alternates'));
 const head=join(dir,'.git/HEAD');await rm(head);await mkdir(head);await assert.rejects(k.validateGitMetadata(track,opts),/invalid Git metadata/);assert.ok(!calls.some(c=>c[0]==='git'));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('utility cleanup preserves original failure and uses verified immutable container ID, never a foreign name',async()=>{
 const opts={image,files:[{source:'/protected/file',destination:'file'}],argv:['cat','file'],owners:[0],trustedAcl:true,maxBytes:1024,timeoutMs:1000};
 for(const foreign of [false,true]){const calls=[];let name;const runner=async(exe,args)=>{calls.push([exe,...args]);if(exe==='sh'){name=args[args.indexOf('--name')+1];return {code:125,stdout:'',stderr:'TOOLKIT_STAGE_CLEANUP_FAILED:27\nsynthetic-private'};}if(args[1]==='inspect')return ok(JSON.stringify([{Id:id,Name:'/'+name,Config:{Labels:{'io.komodo-toolkit.operation':foreign?'foreign':name}}}]));if(args[0]==='rm')return {code:1,stdout:'',stderr:'synthetic-private'};throw Error('Unexpected request');};
 await assert.rejects(k.runUtilityWithFiles(runner,opts),e=>e.message.includes('exit 27')&&e.message.includes('temporary archive cleanup failed')&&e.message.includes('container cleanup unconfirmed')&&!e.message.includes('synthetic-private'));
 const deletes=calls.filter(c=>c[1]==='rm');assert.deepEqual(deletes,foreign?[]:[['docker','rm','--force',id]]);
 }
});
test('resource preflight never interprets plain transport errors as native absence or a name as ownership',async()=>{
 const target={kind:'Stack',identity:{name:'fixture'}};const message='Did not find any Stack matching fixture';
 for(const e of [new Error(message),message,{status:403,result:{error:message}},{status:500,result:{error:'Did not find any Stack matching other'}}])assert.equal((await k.preflightKomodoResources({read:async()=>{throw e;}},[target],[],1000))[0].status,'unverifiable');
 assert.equal((await k.preflightKomodoResources({read:async()=>{throw {status:500,result:{error:message}};}},[target],[],1000))[0].status,'absent');
 const data={_id:{$oid:'a'.repeat(24)},name:'fixture',config:{server_id:'b'.repeat(24)},tags:[]};assert.equal((await k.preflightKomodoResources({read:async()=>data},[target],[],1000))[0].status,'identity-only');assert.equal((await k.preflightKomodoResources({read:async()=>data},[{...target,serverId:'c'.repeat(24)}],[],1000))[0].status,'conflict');
});
test('utility staging detects altered archive bytes before invoking caller command and removes private staging after failure',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-stage17-'));const oldPath=process.env.PATH,oldTmp=process.env.TMPDIR;try{const bin=join(dir,'bin'),scratch=join(dir,'scratch'),file=join(dir,'file'),out=join(dir,'executed');await mkdir(bin);await mkdir(scratch);await writeFile(file,'public fixture');
 await writeFile(join(bin,'docker'),`#!/usr/bin/env python3\nimport sys, subprocess\na=sys.argv[1:]\nif a[0]!='run': sys.exit(1)\ni=a.index('python3'); data=sys.stdin.buffer.read(); data=bytes([data[0]^1])+data[1:]\np=subprocess.run(['python3','-c',a[i+2],*a[i+3:]],input=data)\nsys.exit(p.returncode)\n`,{mode:0o700});process.env.PATH=bin+':'+oldPath;process.env.TMPDIR=scratch;
 await assert.rejects(k.runUtilityWithFiles(run,{image,files:[{source:file,destination:'file'}],argv:['sh','-c','touch '+out],owners,trustedAcl:true,maxBytes:1024,timeoutMs:5000}),/failed/);assert.deepEqual(await readdir(scratch),[]);assert.ok(!(await readdir(dir)).includes('executed'));
 }finally{process.env.PATH=oldPath;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;await rm(dir,{recursive:true,force:true});}
});
test('native pull handles cached completion, Docker Hub aliases, failed Update diagnostics and configuration-digest rejection without retry',async()=>{
 const oid='1'.repeat(24),server='2'.repeat(24),uid='3'.repeat(24),digest='sha256:'+'c'.repeat(64),ref='busybox@'+digest;
 for(const mode of ['cached','failed','wrong-digest','denied']){let pulls=0;const update={_id:{$oid:uid},operation:'PullDeployment',target:{type:'Deployment',id:oid},status:'Complete',success:mode!=='failed',logs:mode==='failed'?[{stderr:'PASSWORD=synthetic-secret\nnetwork failure'}]:[]};
 const client={async read(type){if(type==='GetDeployment'){if(mode==='denied')throw {status:403,result:{error:'synthetic-secret'}};return {_id:{$oid:oid},name:'fixture',config:{server_id:server,swarm_id:'',image:{type:'Image',params:{image:ref}},image_registry_account:'account'}};}if(type==='GetServer')return {_id:{$oid:server},name:'server',config:{enabled:true,address:'fixture'}};if(type==='GetUpdate')return update;throw Error('Unexpected native read');},async execute(type,params){assert.equal(type,'PullDeployment');assert.deepEqual(params,{deployment:oid});pulls++;return update;}};
 const runner=async(exe,args)=>{assert.equal(exe,'docker');if(args[0]==='info')return ok('daemon');if(args[0]==='image'&&args[1]==='inspect')return ok(JSON.stringify([{Id:digest,RepoDigests:mode==='wrong-digest'?[]:['docker.io/library/busybox@'+digest]}]));throw Error('Unexpected command');};
 const options={deployment:{id:oid},serverId:server,image:ref,daemonEvidence:{serverId:server,pullDaemonId:'daemon',inspectionDaemonId:'daemon'},timeoutMs:1000,intervalMs:1};
 if(mode==='cached')assert.equal((await k.pullDeploymentImageVerified(client,runner,options)).success,true);else await assert.rejects(k.pullDeploymentImageVerified(client,runner,options),e=>!e.message.includes('synthetic-secret')&&(mode!=='failed'||e.message.includes('network failure')));assert.equal(pulls,mode==='denied'?0:1);
 }
});
