import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as core from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {mockCommands,mockKomodo,mockPrompts} from '../packages/testkit/dist/index.js';
const run=localCommandRunner({maxOutputBytes:1_048_576});
const result=(stdout='',code=0)=>({stdout,code,stderr:''});
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const schema={version:1,fields:[{key:'NAME',type:'string',required:true},{key:'PORT',type:'integer',default:80}]};
test('strict JSON rejects duplicate decoded keys, overflow, and deep nesting; accepts ordinary JSON',()=>{
 for(const bad of ['{"x":1,"x":2}','{"outer":{"x":1,"\\u0078":2}}','[1e999]','[01]','['.repeat(66)+'0'+']'.repeat(66)])assert.throws(()=>core.parseStrictJson(bad));
 assert.deepEqual(core.parseStrictJson('{"x":[{"a":1},{"a":2}],"y":"\\\"{}"}'),{x:[{a:1},{a:2}],y:'"{}'});
});
test('manifest and formatting reject ambiguous source-controlled JSON',async()=>{
 const manifest={version:1,application:'fixture',configuration:{path:'config.json',format:'json',schema}};
 await assert.rejects(core.generateIntegration(manifest,async()=>'{"NAME":"one","NAME":"two"}'),/Duplicate/);
 assert.throws(()=>core.formatConfigurationFile('json',schema,'{"NAME":"one","NAME":"two"}',{NAME:'three'}),/Duplicate/);
});
test('ordinary JSON variable uses caller validation; never accepts duplicate fields',async()=>{
 const expected=[{method:'read',type:'GetVariable',params:{name:'V'},response:{name:'V',is_secret:false,value:'{"NAME":"a","PORT":80}'}}];
 const m=mockKomodo(expected);assert.equal((await core.readJsonVariable(m,'V',100,v=>core.validateConfiguration(schema,v))).PORT,80);m.assertDone();
 const bad=mockKomodo([{...expected[0],response:{...expected[0].response,value:'{"NAME":"a","NAME":"b"}'}}]);await assert.rejects(core.readJsonVariable(bad,'V',100,v=>v),/Duplicate/);bad.assertDone();
});
test('structured TOML parser runs real Python, rejects duplicate and non-JSON values',async()=>{
 assert.deepEqual(await core.parseStructuredConfig('toml','[network]\nport=80\n',run,2000),{network:{port:80}});
 for(const bad of ['x=1\nx=2','date=2025-01-01','x=inf'])await assert.rejects(core.parseStructuredConfig('toml',bad,run,2000));
});
test('structured YAML parser runs real PyYAML with strict data-only keys and no aliases',async()=>{
 assert.deepEqual(await core.parseStructuredConfig('yaml','network:\n  port: 80\n  values: [one, two]\n',run,2000),{network:{port:80,values:['one','two']}});
 for(const bad of ['x: 1\nx: 2','1: value','x: &a 1\ny: *a','x: !!python/object:foo {}','x: 2025-01-01','x: .inf'])await assert.rejects(core.parseStructuredConfig('yaml',bad,run,2000));
});
test('exact resource identities and caller-selected native resource references',()=>{
 const items=[{name:'a',id:'1'},{name:'b',_id:{$oid:'2'}}];assert.equal(core.resolveResource(items,{id:'2'}),items[1]);assert.equal(core.resolveResource(items,{name:'B'}),null);assert.throws(()=>core.resolveResource([...items,items[0]],{name:'a'}));
 core.validateResourceReferences({stack:[{name:'app',tags:['demo'],config:{server:'s'}}]},['stack','server'],[{type:'server',name:'s'}],[{type:'server',name:'s'}]);
 assert.throws(()=>core.validateResourceReferences({stack:[{name:'a'},{name:'a'}]},['stack']));assert.throws(()=>core.validateResourceReferences({stack:[{name:'a'}]},['stack'],[{type:'stack',name:'b'}]));
});
test('trusted checkout uses real Git and rejects wrong SHA, remote, dirty/untracked content and protected-path failures',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-trusted-'));const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'});const inspect=async p=>({canonical:p,kind:'directory',uid:0,mode:0o755});
 try{git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('remote','add','origin','https://github.com/example/demo.git');await writeFile(join(dir,'a'),'a');git('add','.');git('commit','-qm','fixture');const sha=git('rev-parse','HEAD').trim();const check=(rev=sha,remote='git@github.com:example/demo.git',inspector=inspect)=>core.assertTrustedCheckout(run,dir,rev,remote,inspector,[0],2000);
 await check();await assert.rejects(check('a'.repeat(40)));await assert.rejects(check(sha,'git@github.com:example/other.git'));await assert.rejects(check(sha,undefined,async p=>({...await inspect(p),mode:0o777})));await writeFile(join(dir,'untracked'),'b');await assert.rejects(check(),/Dirty/);await rm(join(dir,'untracked'));await writeFile(join(dir,'a'),'changed');await assert.rejects(check(),/Dirty/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
const target={repository:'example/demo',head:'setup/feature',base:'main'};
const pr={number:7,state:'open',html_url:'https://github.com/example/demo/pull/7',head:{ref:target.head,repo:{full_name:target.repository}},base:{ref:target.base,repo:{full_name:target.repository}}};
const options=(fetch)=>({token:'fixture-token',timeoutMs:200,maxResponseBytes:10000,fetch});
test('GitHub exact open pull request search and explicit create/update use scoped requests',async()=>{
 const calls=[];const responses=[[pr],pr,pr,pr];const opts=options(async(url,req)=>{assert.equal(req.redirect,'error');assert.equal(req.headers.Authorization,'Bearer fixture-token');assert.ok(url.startsWith('https://api.github.com/repos/example/demo/pulls'));calls.push({url,method:req.method,body:req.body&&JSON.parse(req.body)});return json(responses.shift());});
 assert.deepEqual(await core.findOpenPull(target,opts),{number:7,url:pr.html_url});assert.equal(new URL(calls[0].url).searchParams.get('head'),'example:setup/feature');await core.createPull(target,{title:'Fixture',body:'Text'},opts);await core.updatePull(target,7,{title:'Edited',body:'Text'},opts);
 assert.deepEqual(calls.map(x=>x.method),['GET','POST','GET','PATCH']);assert.deepEqual(calls[1].body,{title:'Fixture',body:'Text',head:target.head,base:target.base});assert.deepEqual(calls[3].body,{title:'Edited',body:'Text'});
});
test('GitHub rejects denied access, fork, ambiguity, oversized responses and unrelated update before mutation',async()=>{
 await assert.rejects(core.findOpenPull(target,options(async()=>json({message:'fixture-token'},403))),e=>e.message.includes('403')&&!e.message.includes('fixture-token'));
 const wrong={...pr,head:{...pr.head,repo:{full_name:'other/demo'}}};await assert.rejects(core.findOpenPull(target,options(async()=>json([wrong]))),/identity/);await assert.rejects(core.findOpenPull(target,options(async()=>json([pr,pr]))),/Ambiguous/);
 let calls=0;await assert.rejects(core.updatePull(target,7,{title:'x',body:''},options(async()=>{calls++;return json(wrong); })));assert.equal(calls,1);
 await assert.rejects(core.findOpenPull(target,{...options(async()=>json([pr])),maxResponseBytes:1}),/limit/);await assert.rejects(core.findOpenPull(target,{...options(async()=>new Promise(()=>{})),timeoutMs:10}),/timed out/);
});
test('host tools, scoped flock contention, and CIDR overlap execute real local tools',async()=>{
 await core.requireHostTools(run,['sh','flock','git'],1000);await assert.rejects(core.requireHostTools(run,['nonexistent-tool-fixture'],1000));await assert.rejects(core.requireHostTools(run,['x;touch /tmp/unsafe'],1000));
 const dir=await mkdtemp(join(tmpdir(),'toolkit-lock-'));try{const lock=join(dir,'lock');await writeFile(lock,'');assert.equal(await core.runLocked(run,lock,['printf','%s','literal;not shell'],1000,0),'literal;not shell');
 const nested=await core.runLocked(run,lock,['sh','-c','if flock -n -- "$1" true; then exit 1; else printf busy; fi','sh',lock],1000,0);assert.equal(nested,'busy');assert.equal(await readFile(lock,'utf8'),'');}finally{await rm(dir,{recursive:true,force:true});}
 assert.equal(await core.cidrOverlap(run,'10.0.0.0/8','10.2.0.0/16',1000),true);assert.equal(await core.cidrOverlap(run,'10.0.0.0/8','fd00::/8',1000),false);assert.equal(await core.cidrOverlap(run,'fd00::/8','fd00:1::/32',1000),true);await assert.rejects(core.cidrOverlap(run,'10.1.1.1/8','10.0.0.0/8',1000));
});
test('Docker native context, exact digest and Compose validation commands; fail on mismatch',async()=>{
 const image='example.invalid/utility@sha256:'+'a'.repeat(64);const timeoutMs=50;const expect=(executable,args,stdout='')=>({executable,args,options:{timeoutMs},result:result(stdout)});
 const m=mockCommands([expect('docker',['context','show'],'test\n'),expect('docker',['version','--format','{{.Server.Version}}'],'27.5.0\n'),expect('docker',['pull',image]),expect('docker',['image','inspect',image],JSON.stringify([{RepoDigests:[image]}])),expect('docker',['compose','-p','test','-f','/srv/compose.yaml','config','--quiet'])]);
 assert.equal(await core.assertDockerContext(m.run,'test',timeoutMs),'27.5.0');await core.pullPinnedImage(m.run,image,timeoutMs);await core.validateCompose(m.run,['docker','compose'],'test','/srv/compose.yaml',timeoutMs);m.assertDone();
 const bad=mockCommands([expect('docker',['image','inspect',image],'[{"RepoDigests":[]}]')]);await assert.rejects(core.assertLocalImage(bad.run,image,timeoutMs),/digest mismatch/);
});
test('mount and POSIX ACL check use strict native data; extended ACL rejected',async()=>{
 const timeoutMs=50;const fixture=(executable,args,stdout)=>({executable,args,options:{timeoutMs},result:result(stdout)});const path='/srv/data';const acl=['--omit-header','--absolute-names','--',path];
 const m=mockCommands([fixture('findmnt',['--json','--target',path,'--output','TARGET,SOURCE,FSTYPE'],'{"filesystems":[{"target":"/srv","source":"pool/data","fstype":"zfs"}]}'),fixture('getfacl',acl,'user::rwx\ngroup::r-x\nother::---\n'),fixture('getfacl',acl,'user::rwx\nuser:alice:rwx\ngroup::r-x\nmask::rwx\nother::---\n')]);
 await core.assertMount(m.run,path,{target:'/srv',source:'pool/data',fstype:'zfs'},timeoutMs);await core.assertNoExtendedPosixAcl(m.run,path,timeoutMs);await assert.rejects(core.assertNoExtendedPosixAcl(m.run,path,timeoutMs),/ACL/);m.assertDone();
});
test('native terminal form executes real POSIX question script, reuses a single terminal and returns values without saving',async()=>{
 const answers=['A literal $(not-executed)','42','yes'];let announced,closed=0,requests=0;
 const client={async execute_server_terminal(p,c){assert.equal(p.terminal,announced);assert.equal(p.init.recreate,'Never');const reply=answers.shift();assert.notEqual(reply,undefined);const output=await run('sh',['-c',p.command],{timeoutMs:1000,stdin:reply+'\n'});assert.equal(output.code,0);for(const line of output.stdout.trimEnd().split('\n'))c.onLine(line);c.onFinish('0');requests++;},async write(type,p){assert.equal(type,'DeleteTerminal');assert.equal(p.terminal,announced);closed++;return {};}};
 const value=await core.collectTerminalConfiguration(client,'fixture',schema,{}, {timeoutMs:3000,cleanupMs:500,maxOutputChars:5000,maxInputChars:200,onTerminal:name=>announced=name,confirm:true});assert.deepEqual({...value},{NAME:'A literal $(not-executed)',PORT:42});assert.equal(closed,1);assert.equal(requests,3);assert.equal(answers.length,0);
});
test('terminal cancellation and missing completion are not treated as accepted configuration',async()=>{
 let terminal,closed=0;const opts={timeoutMs:1000,cleanupMs:200,maxOutputChars:5000,maxInputChars:200,onTerminal:name=>terminal=name};
 const client={async execute_server_terminal(p,c){const o=await run('sh',['-c',p.command],{timeoutMs:500,stdin:':cancel\n'});for(const line of o.stdout.trimEnd().split('\n'))c.onLine(line);c.onFinish('0');},async write(type,p){assert.equal(p.terminal,terminal);closed++;return {};}};
 assert.equal(await core.collectTerminalConfiguration(client,'fixture',schema,{},opts),null);assert.equal(closed,1);await assert.rejects(core.collectTerminalConfiguration({...client,async execute_server_terminal(){}},'fixture',schema,{},opts),/not confirmed/);assert.equal(closed,2);
});
test('optional testkit prompt fixtures share the form contract',async()=>{const m=mockPrompts([{key:'NAME',reply:{kind:'value',value:'test'}},{key:'PORT',reply:{kind:'default'}}],true);const proposed=await core.collectConfiguration(schema,{},m,{timeoutMs:100,confirm:true});assert.deepEqual({...proposed},{NAME:'test',PORT:80});m.assertDone();});
test('minimal scaffold generates only the declared manifest and outputs from the existing config',async()=>{
 const manifest={version:1,application:'fixture',configuration:{path:'config.json',format:'json',schema},variable:{name:'FIXTURE',fields:{port:'PORT'},resourceOutput:'komodo/variables.toml'}};
 const read=async path=>{assert.equal(path,'config.json');return '{"NAME":"test","PORT":42}';};
 const result=await core.scaffoldIntegration(manifest,read);assert.deepEqual(Object.keys(result.files).sort(),['komodo/manifest.json','komodo/variables.toml']);assert.deepEqual(JSON.parse(result.files['komodo/manifest.json']),manifest);assert.equal(result.variable.value,'{"port":42}');await assert.rejects(core.scaffoldIntegration(manifest,read,{manifestOutput:'config.json'}),/collision/);
});
test('trusted build reader rejects symlinks, traversal, oversized and invalid UTF-8 input',async()=>{
 const {readTrustedArtifact}=await import('../packages/core/dist/files.js');const {symlink}=await import('node:fs/promises');const dir=await mkdtemp(join(tmpdir(),'toolkit-input-'));
 try{await writeFile(join(dir,'file'),'hello');await symlink('file',join(dir,'link'));await writeFile(join(dir,'invalid'),Buffer.from([255]));assert.equal(await readTrustedArtifact(dir,'file',5),'hello');await assert.rejects(readTrustedArtifact(dir,'file',4));await assert.rejects(readTrustedArtifact(dir,'link'));await assert.rejects(readTrustedArtifact(dir,'../file'));await assert.rejects(readTrustedArtifact(dir,'invalid'));}finally{await rm(dir,{recursive:true,force:true});}
});
test('utility invocation uses immutable image and cleans only confirmed owned failed containers',async()=>{
 const image='example.invalid/utility@sha256:'+'a'.repeat(64);let name;const calls=[];
 const runner=async(executable,args,opts)=>{assert.equal(executable,'docker');calls.push(args);if(args[0]==='run'){name=args[2];assert.match(name,/^toolkit-/);assert.equal(args[4],`io.komodo-toolkit.operation=${name}`);assert.ok(args.includes(image));assert.ok(args.includes('--network=none'));assert.equal(opts.stdin,'fixture');return result('',1);}if(args[0]==='container')return result(JSON.stringify([{Name:`/${name}`,Config:{Labels:{'io.komodo-toolkit.operation':name}}}]));if(args[0]==='rm'){assert.deepEqual(args,['rm','--force',name]);return result();}throw Error('unexpected');};
 await assert.rejects(core.runUtility(runner,image,['python3','-'],50,'fixture'),/owned container removal requested/);assert.equal(calls.length,3);
 let removed=false;await assert.rejects(core.runUtility(async(executable,args)=>{if(args[0]==='run')return result('',1);if(args[0]==='container')return result('[{"Name":"/other","Config":{"Labels":{}}}]');removed=true;return result();},image,['python3'],50),/cleanup unconfirmed/);assert.equal(removed,false);
 assert.equal(await core.runUtility(async()=>result('ok'),image,['python3'],50),'ok');
});
