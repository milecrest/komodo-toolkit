import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfiguration, validateSchema, collectConfiguration, generateIntegration, relativePath, renderActions, renderVariable, bundleAction, utilityArgs, assertProtectedPath, chooseCompose, inspectDocker, readApprovedFile, githubRemoteIdentity, pathsOverlap, runTerminalCommand } from '../packages/core/dist/index.js';
import { writeArtifact } from '../packages/core/dist/files.js';
import { mockCommands } from '../packages/testkit/dist/index.js';
const schema={version:1,fields:[{key:'HOST',type:'string',required:true},{key:'PORT',type:'integer',default:8080,min:1,max:65535},{key:'REMOTE',type:'boolean',default:false},{key:'DOMAIN',type:'string',required:true,when:{key:'REMOTE',equals:true}},{key:'REF',type:'string',secretReference:true}]};
const obj=v=>JSON.parse(JSON.stringify(v));
const parseToml=raw=>JSON.parse(execFileSync('python3',['-c','import json,sys,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read())))'],{input:raw,encoding:'utf8'}));
test('schema: typed env, defaults, conditional fields, choices and validation',()=>{
 assert.deepEqual(obj(validateConfiguration(schema,{HOST:'local',REMOTE:'false',DOMAIN:'ignored'})),{HOST:'local',PORT:8080,REMOTE:false});
 assert.deepEqual(obj(validateConfiguration(schema,{HOST:'local',REMOTE:'true',DOMAIN:'example.invalid',PORT:'443'})),{HOST:'local',PORT:443,REMOTE:true,DOMAIN:'example.invalid'});
 for(const input of [{},{HOST:'x',PORT:'70000'},{HOST:'x',PORT:'0x10'},{HOST:'x',REMOTE:'yes'},{HOST:'x',REMOTE:true},{HOST:'x',extra:'y'},{HOST:'x',REF:''}])assert.throws(()=>validateConfiguration(schema,input));
 assert.throws(()=>validateSchema({version:1,fields:[{key:'X',type:'string',when:{key:'Y',equals:true}}]}));
 assert.throws(()=>validateSchema({version:1,fields:[{key:'constructor',type:'string'}]}));
 assert.throws(()=>validateSchema({version:1,fields:[{key:'X',type:'integer',choices:['1']}]}));
 assert.throws(()=>validateSchema({version:1,fields:[{key:'X',type:'string',choices:['a'],default:'b'}]}));
});
test('interactive form shares noninteractive validation; retries, confirmation and cancellation',async()=>{
 const answers=[{kind:'default'},{kind:'value',value:'bad'},{kind:'value',value:'443'},{kind:'value',value:'true'},{kind:'value',value:'example.invalid'},{kind:'skip'}];const requests=[];
 const values=await collectConfiguration(schema,{HOST:'local'},{async prompt(r){requests.push(r);return answers.shift();},async confirm(){return true;}},{timeoutMs:1000,confirm:true});
 assert.deepEqual(obj(values),obj(validateConfiguration(schema,{HOST:'local',PORT:443,REMOTE:true,DOMAIN:'example.invalid'})));assert.match(requests[2].error,/Invalid/);
 assert.equal(await collectConfiguration(schema,{}, {async prompt(){return {kind:'cancel'};}},{timeoutMs:100}),null);
 assert.equal(await collectConfiguration({version:1,fields:[]},{},{async prompt(){throw Error('not expected');},async confirm(){return false;}},{timeoutMs:100,confirm:true}),null);
 await assert.rejects(collectConfiguration(schema,{}, {prompt:()=>new Promise(()=>{})},{timeoutMs:5}),/timed out/);
});
test('manifest: exact application projection, resource generation from same file, deterministic no writes',async()=>{
 const manifest={version:1,application:'demo',configuration:{path:'config/site.env',format:'env',schema},variable:{name:'SETTINGS',fields:{host:'HOST',port:'PORT'},resourceOutput:'komodo/variables.toml'},resourceTemplates:[{entry:'templates/stack.toml',output:'komodo/stack.toml'}],actions:{output:'komodo/actions.toml',entries:[{name:'demo-check',entry:'src/check.ts'}]},nativeFiles:['compose.yaml']};
 const files={'config/site.env':'HOST=local\nPORT=443\nREMOTE=false\nREF=external-reference\n','templates/stack.toml':'[[stack]]\nname = {{config:HOST}}\n[stack.config]\nserver = "native"\n','src/check.ts':'console.log("hello");','compose.yaml':'services: {}'};
 const read=async p=>{assert.ok(Object.hasOwn(files,p));return files[p];};const bundle=async(_p,source)=>source;
 const result=await generateIntegration(manifest,read,bundle);assert.deepEqual(obj(result),obj(await generateIntegration(manifest,read,bundle)));
 assert.deepEqual(JSON.parse(result.variable.value),{host:'local',port:443});assert.equal(parseToml(result.files['komodo/variables.toml']).variable[0].value,result.variable.value);assert.equal(parseToml(result.files['komodo/stack.toml']).stack[0].name,'local');assert.equal(parseToml(result.files['komodo/actions.toml']).action[0].config.file_contents,files['src/check.ts']);
 await assert.rejects(generateIntegration({...manifest,variable:{...manifest.variable,fields:{bad:'UNKNOWN'}}},read,bundle),/Unknown projection/);
 await assert.rejects(generateIntegration({...manifest,actions:{...manifest.actions,output:'config/site.env'}},read,bundle),/collision/);
 await assert.rejects(generateIntegration({...manifest,actions:{...manifest.actions,output:'KOMODO/VARIABLES.TOML'}},read,bundle),/Duplicate/);
 await assert.rejects(generateIntegration(manifest,read),/bundler/);
});
test('native TOML serializes source and hostile-looking data literally',()=>{
 const source='console.log("hello");\n// triple \'\'\' \\ \u0001 \u007f 🐍';const text=renderActions([{name:'a"b',source,tags:['a','b'],arguments:'x = "y"\n'}]);assert.equal(parseToml(text).action[0].config.file_contents,source);
 assert.throws(()=>renderActions([{name:'a',source},{name:'a',source}]));assert.equal(parseToml(renderVariable('A','{"x":"\\""}')).variable[0].is_secret,false);
 for(const p of ['../x','a/../x','/a','a\\b','a//b','a/CON.txt','a/.','a:b'])assert.throws(()=>relativePath(p));
});
test('bundling rejects warnings, external imports and multiple outputs',async()=>{
 const good={outputFiles:[{text:'console.log(1);'}],metafile:{outputs:{'out.js':{imports:[]}}},warnings:[]};
 assert.equal(await bundleAction('src/main.ts',async opts=>{assert.equal(opts.bundle,true);assert.equal(opts.write,false);return good;}),good.outputFiles[0].text);
 for(const bad of [{...good,warnings:[{}]},{...good,metafile:{outputs:{a:{imports:[{path:'external'}]}}}},{...good,outputFiles:[...good.outputFiles,...good.outputFiles]}])await assert.rejects(bundleAction('src/main.ts',async()=>bad));
});
test('host path and utility arguments fail closed on unsafe input',async()=>{
 const inspect=async p=>({canonical:p,kind:'directory',uid:0,mode:0o755});await assertProtectedPath('/srv/app',inspect,[0]);
 await assert.rejects(assertProtectedPath('/srv/app',async p=>({...await inspect(p),mode:p==='/srv'?0o777:0o755}),[0]));
 await assert.rejects(assertProtectedPath('/srv/app',async p=>({...await inspect(p),canonical:'/other'}),[0]));
 assert.equal(pathsOverlap('/srv/a','/srv/ab'),false);assert.equal(pathsOverlap('/srv/a','/srv/a/b'),true);
 const image='example.invalid/utility@sha256:'+'a'.repeat(64);const args=utilityArgs(image,['python3','-'],[{source:'/srv/input.txt',target:'/input/file'}]);for(const flag of ['--network=none','--read-only','--cap-drop=ALL','--pull=never'])assert.ok(args.includes(flag));assert.ok(args.includes('type=bind,src=/srv/input.txt,dst=/input/file,readonly'));
 for(const bad of ['/','/var/run/docker.sock','/srv/x,readonly','/srv/../x'])assert.throws(()=>utilityArgs(image,['python3'],[{source:bad,target:'/input/file'}]));assert.throws(()=>utilityArgs('utility:latest',['python3']));
});
test('Compose fallback and Docker inspection use exact argv',async()=>{
 const result=(code,stdout='')=>({code,stdout,stderr:''});const mock=mockCommands([{executable:'docker',args:['compose','version'],options:{timeoutMs:50},result:result(1)},{executable:'docker-compose',args:['version'],options:{timeoutMs:50},result:result(0)},{executable:'docker',args:['network','inspect','demo'],options:{timeoutMs:50},result:result(0,'[{"Name":"demo"}]')}]);
 assert.deepEqual(await chooseCompose(mock.run,50),['docker-compose']);assert.equal((await inspectDocker(mock.run,'network','demo',50)).Name,'demo');mock.assertDone();await assert.rejects(inspectDocker(mock.run,'network','--help',50));
});
test('read exact committed Git file, not dirty checkout or symlink',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-git-'));const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'});try{
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');await writeFile(join(dir,'config.env'),'KEY=approved\n');await symlink('config.env',join(dir,'link'));git('add','.');git('commit','-qm','fixture');const sha=git('rev-parse','HEAD').trim();await writeFile(join(dir,'config.env'),'KEY=dirty\n');
 const runner=async(executable,args,options)=>{try{return {code:0,stdout:execFileSync(executable,args,{encoding:'utf8',timeout:options.timeoutMs,stdio:['ignore','pipe','pipe']}),stderr:''};}catch{return {code:1,stdout:'',stderr:''};}};
 assert.equal(await readApprovedFile(runner,dir,sha,'config.env',1000),'KEY=approved\n');await assert.rejects(readApprovedFile(runner,dir,sha,'link',1000));await assert.rejects(readApprovedFile(runner,dir,'HEAD','config.env',1000));
 }finally{await rm(dir,{recursive:true,force:true});}
 assert.equal(githubRemoteIdentity('git@github.com:Example/Repo.git'),'github.com/example/repo');assert.equal(githubRemoteIdentity('https://token@github.com/example/repo.git'),'github.com/example/repo');assert.throws(()=>githubRemoteIdentity('https://github.com.evil.invalid/example/repo'));assert.throws(()=>githubRemoteIdentity('ssh://git@github.com:2222/example/repo'));
});
test('explicit artifact writes: no overwrite by default, no traversal or symlink',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-files-'));try{await mkdir(join(dir,'out'));await writeArtifact(dir,'out/a.toml','old');assert.equal((await stat(join(dir,'out/a.toml'))).mode&0o777,0o600);await assert.rejects(writeArtifact(dir,'out/a.toml','new'));assert.equal(await readFile(join(dir,'out/a.toml'),'utf8'),'old');await writeArtifact(dir,'out/a.toml','new',{replace:true});assert.equal(await readFile(join(dir,'out/a.toml'),'utf8'),'new');await symlink('/tmp',join(dir,'link'));await assert.rejects(writeArtifact(dir,'link/x','bad'));await symlink('a.toml',join(dir,'out/sym'));await assert.rejects(writeArtifact(dir,'out/sym','bad',{replace:true}));}finally{await rm(dir,{recursive:true,force:true});}
});
test('terminal command requires confirmed exit, bounded output and cleanup',async()=>{
 let terminal;let cleaned=0;const client={async execute_server_terminal(p,c){terminal=p.terminal;assert.equal(p.init.recreate,'Never');c.onLine('private-token');c.onFinish('0');},async write(type,p){assert.equal(type,'DeleteTerminal');assert.equal(p.terminal,terminal);cleaned++;return {};}};const opts={timeoutMs:100,cleanupMs:100,maxOutputChars:100,secrets:['private-token']};assert.equal(await runTerminalCommand(client,'server',['printf','x'],opts),'[REDACTED]\n');assert.equal(cleaned,1);
 await assert.rejects(runTerminalCommand(client,'server',['printf','x'],{...opts,maxOutputChars:1}),/failed/);
 await assert.rejects(runTerminalCommand({...client,async execute_server_terminal(p){terminal=p.terminal;}},'server',['true'],opts),/failed/);
 await assert.rejects(runTerminalCommand({...client,async write(){throw Error('denied');}},'server',['true'],opts),/cleanup unconfirmed/);
});

test('nested explicit projections retain exact declared shape and reject unsafe leaves',async()=>{
 const {projectJsonShape}=await import('../packages/core/dist/config.js');const source={HOST:'local',PORT:443,OTHER:'ignored'};
 assert.deepEqual(obj(projectJsonShape(source,{network:{host:'HOST',ports:['PORT']}})),{network:{host:'local',ports:[443]}});
 assert.throws(()=>projectJsonShape(source,{bad:{ref:'OTHER'}},['OTHER']));assert.throws(()=>projectJsonShape(source,{missing:'UNKNOWN'}));
 const cyclic={};cyclic.x=cyclic;assert.throws(()=>projectJsonShape(source,cyclic));
 const m={version:1,application:'demo',configuration:{path:'site.env',format:'env',schema},variable:{name:'SETTINGS',shape:{network:{host:'HOST',port:'PORT'}}}};
 assert.deepEqual(JSON.parse((await generateIntegration(m,async()=> 'HOST=local\nPORT=443\n')).variable.value),{network:{host:'local',port:443}});
});
test('local runner preserves literal argv, limits output and bounds wait',async()=>{
 const {localCommandRunner}=await import('../packages/core/dist/local-command.js');const run=localCommandRunner({maxOutputBytes:64});
 assert.deepEqual(await run('printf',['%s','a;$(false)'],{timeoutMs:1000}),{code:0,stdout:'a;$(false)',stderr:''});
 await assert.rejects(run('sh',['-c','while :; do printf 1234567890; done'],{timeoutMs:1000}),/output limit/);
 await assert.rejects(run('sleep',['10'],{timeoutMs:30}),/timed out/);
});
test('plain terminal questions and explicit proposed file formatting use the shared schema',async()=>{
 const {terminalFormIO,formatConfigurationFile}=await import('../packages/core/dist/index.js');const questions=[];const answers=[':default','443','false',':skip','yes'];
 const proposed=await collectConfiguration(schema,{HOST:'local'},terminalFormIO(async q=>{questions.push(q);return answers.shift();}),{timeoutMs:500,confirm:true});
 assert.deepEqual(obj(proposed),{HOST:'local',PORT:443,REMOTE:false});assert.ok(questions[0].includes('Current/default: "local"'));assert.ok(!questions.some(q=>q.startsWith('DOMAIN')));
 assert.equal(formatConfigurationFile('env',schema,'# keep\nHOST=local\nDOMAIN=old\n',proposed),'# keep\nHOST=local\nPORT=443\nREMOTE=false\n');
 assert.deepEqual(JSON.parse(formatConfigurationFile('json',schema,'{}',proposed)),obj(proposed));
});
