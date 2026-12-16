import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp,rm,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import * as core from '../packages/core/dist/index.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const run=localCommandRunner({maxOutputBytes:1_048_576});
const parse=(format,text)=>core.parseStructuredConfig(format,text,run,2000);
const schema={version:1,fields:[{key:'NAME',type:'string',required:true},{key:'PORT',type:'integer',default:80},{key:'ENABLED',type:'boolean',default:false}]};
for(const [format,original] of [['yaml','NAME: "old"\nPORT: 90\n'],['toml','NAME = "old"\nPORT = 90\n']]){
 test(`${format} authoritative source: form values, exact JSON projection, deterministic native output`,async()=>{
  const proposed={NAME:'literal "+\\ \n é',PORT:1234,ENABLED:true};
  const text=await core.formatStructuredConfigurationFile(format,schema,original,proposed,run,2000);
  assert.deepEqual(await parse(format,text),proposed);
  const manifest={version:1,application:'fixture',configuration:{path:'settings.'+format,format,schema},variable:{name:'SETTINGS',shape:{network:{port:'PORT'}}},resourceTemplates:[{entry:'template.toml',output:'komodo/stack.toml'}]};
  const read=async p=>p===manifest.configuration.path?text:'[[stack]]\nname = {{config:NAME}}\n';
  const validated=[];const options={parseStructured:parse,validateResource:async(p,c)=>{validated.push(p);await parse('toml',c);}};
  const result=await core.generateIntegration(manifest,read,undefined,options);
  assert.deepEqual({...result.configuration},proposed);assert.equal(result.variable.value,'{"network":{"port":1234}}');
  assert.deepEqual(await parse('toml',result.files['komodo/stack.toml']),{stack:[{name:proposed.NAME}]});
  assert.deepEqual(validated,['komodo/stack.toml']);
  assert.deepEqual(result,await core.generateIntegration(manifest,read,undefined,options));
  await assert.rejects(core.generateIntegration(manifest,read),/explicit parser/);
  await assert.rejects(core.formatStructuredConfigurationFile(format,schema,original+'NAME'+(format==='toml'?' = ':': ')+'"duplicate"\n',proposed,run,2000));
  await assert.rejects(core.formatStructuredConfigurationFile(format,schema,original,{NAME:'x',PORT:'bad'},run,2000));
 });
}
test('multi-file native resource validation detects duplicates, missing references, and invalid TOML',async()=>{
 const files={'actions.toml':'[[action]]\nname="one"\n','stack.toml':'[[stack]]\nname="sample"\n[stack.config]\nserver="test"\n'};
 const parser=t=>parse('toml',t);const native=[];
 await core.validateResourceFiles(files,['action','stack','server'],parser,{references:[{type:'action',name:'one'},{type:'server',name:'test'}],external:[{type:'server',name:'test'}],validateNative:async p=>{native.push(p);}});
 assert.deepEqual(native,Object.keys(files));
 await assert.rejects(core.validateResourceFiles({...files,'duplicate.toml':files['actions.toml']},['action','stack'],parser),/Duplicate/);
 await assert.rejects(core.validateResourceFiles(files,['action'],parser,{references:[{type:'action',name:'missing'}]}),/Unresolved/);
 await assert.rejects(core.validateResourceFiles({'bad.toml':'x = ['},['action'],parser));
});
test('explicit generator output validation stops invalid resource output before any file write',async()=>{
 const m={version:1,application:'fixture',configuration:{path:'config.json',format:'json',schema},resourceTemplates:[{entry:'bad.toml',output:'komodo/resource.toml'}]};
 await assert.rejects(core.generateIntegration(m,async p=>p==='config.json'?'{"NAME":"ok"}':'invalid = [',undefined,{validateResource:async(_p,text)=>{await parse('toml',text);}}));
});
test('approved shell script executes the exact committed blob and passes literal arguments',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-approved-'));
 try{const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();git('init','-q');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');await writeFile(join(dir,'script.sh'),'printf "approved:%s" "$1"\n');git('add','script.sh');git('commit','-qm','fixture');const sha=git('rev-parse','HEAD');await writeFile(join(dir,'script.sh'),'printf "mutated"\n');
 assert.equal(await core.runApprovedShellScript(run,dir,sha,'script.sh',['$(exit 8)'],2000),'approved:$(exit 8)');
 await assert.rejects(core.runApprovedShellScript(run,dir,sha,'../script.sh',[],2000));await assert.rejects(core.runApprovedShellScript(run,dir,'HEAD','script.sh',[],2000));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('real host metadata adapter distinguishes regular files and symbolic links',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-path-'));try{await writeFile(join(dir,'data'),'x',{mode:0o600});await symlink('data',join(dir,'alias'));
 const info=await core.inspectHostPath(run,join(dir,'data'),2000);assert.equal(info.canonical,join(dir,'data'));assert.equal(info.kind,'file');assert.equal(info.mode,0o600);
 const link=await core.inspectHostPath(run,join(dir,'alias'),2000);assert.equal(link.kind,'symlink');assert.equal(link.canonical,join(dir,'data'));
 await assert.rejects(core.inspectHostPath(run,join(dir,'missing'),2000));}finally{await rm(dir,{recursive:true,force:true});}
});
test('real loopback TCP probes distinguish a listening port, bind conflict and released port',async()=>{
 const server=createServer(socket=>socket.end());await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;
 try{assert.equal(await core.probeTcp(run,'connect','127.0.0.1',port,2000),true);assert.equal(await core.probeTcp(run,'bind','127.0.0.1',port,2000),false);}finally{await new Promise(resolve=>server.close(resolve));}
 assert.equal(await core.probeTcp(run,'connect','127.0.0.1',port,2000),false);
 // A released port can remain in TIME_WAIT after the preceding connection. A distinct unused port is not guaranteed.
 await assert.rejects(core.probeTcp(run,'bind','example.invalid',port,100));await assert.rejects(core.probeTcp(run,'connect','127.0.0.1',0,100));
});
test('readiness retries false only, propagates errors, and obeys cancellation',async()=>{
 let calls=0;await core.waitForReadiness(async budget=>{assert.ok(budget>0);return ++calls===3;},500,5);assert.equal(calls,3);
 await assert.rejects(core.waitForReadiness(async()=>{throw new Error('denied');},500,5),/denied/);
 const controller=new AbortController();controller.abort();await assert.rejects(core.waitForReadiness(async()=>true,500,5,controller.signal),/cancelled/);
 await assert.rejects(core.waitForReadiness(async()=>false,20,5),/timed out/);
});
test('selected Docker network CIDRs validate real Python CIDR syntax and native identity',async()=>{
 const inspect=async(executable,args,opts)=>executable==='docker'?{code:0,stderr:'',stdout:JSON.stringify([{Name:'fixture',IPAM:{Config:[{Subnet:'10.0.0.0/24'},{Subnet:'fd00::/64'}]}}])}:run(executable,args,opts);
 assert.deepEqual(await core.dockerNetworkCidrs(inspect,'fixture',2000),['10.0.0.0/24','fd00::/64']);await assert.rejects(core.dockerNetworkCidrs(inspect,'other',2000),/identity/);
 const malformed=async()=>({code:0,stderr:'',stdout:'[{"Name":"fixture","Name":"forged"}]'});await assert.rejects(core.inspectDocker(malformed,'network','fixture',100),/Duplicate/);
});
test('utility mount CSV quote injection is refused',()=>{const image='example.invalid/utility@sha256:'+'a'.repeat(64);for(const mount of [{source:'/srv/"quoted',target:'/input/data'},{source:'/srv/data',target:'/input/"target'}])assert.throws(()=>core.utilityArgs(image,['python3'],[mount]),/Unsafe/);});

test('reusable terminal testkit checks command identity, completion and cleanup failure',async()=>{
 const {mockTerminal}=await import('../packages/testkit/dist/index.js');const opts={timeoutMs:500,cleanupMs:500,maxOutputChars:100};
 const step={command:c=>c.includes("'printf'")&&c.includes("'hello'"),lines:['hello'],exitCode:'0'};
 const m=mockTerminal('fixture',[step]);assert.equal(await core.runTerminalCommand(m,'fixture',['printf','hello'],opts),'hello\n');m.assertDone();
 const bad=mockTerminal('fixture',[step],{rejection:new Error('denied')});await assert.rejects(core.runTerminalCommand(bad,'fixture',['printf','hello'],opts),/cleanup unconfirmed/);bad.assertDone();
 const noExit=mockTerminal('fixture',[{...step,exitCode:undefined}]);await assert.rejects(core.runTerminalCommand(noExit,'fixture',['printf','hello'],opts),/failed/);noExit.assertDone();
});
test('generated resource identities and tags are validated before rendering',()=>{
 for(const a of [{name:'bad\nname',source:'x'},{name:'ok',source:'x',tags:['a','a']},{name:'ok',source:'x',tags:'bad'}])assert.throws(()=>core.renderActions([a]));
 assert.throws(()=>core.renderVariable('bad\nname','value'));
});
test('utility execution accepts only explicit read-only mounts; no container starts for unsafe mount',async()=>{
 const image='example.invalid/utility@sha256:'+'a'.repeat(64);let count=0;
 const runner=async(_executable,args)=>{count++;assert.ok(args.includes('type=bind,src=/srv/data,dst=/input/data,readonly'));return {code:0,stdout:'ok',stderr:''};};
 assert.equal(await core.runUtility(runner,image,['python3'],100,undefined,[{source:'/srv/data',target:'/input/data'}]),'ok');
 await assert.rejects(core.runUtility(runner,image,['python3'],100,undefined,[{source:'/run/socket',target:'/input/data'}]));assert.equal(count,1);
});
test('approved Git reads reject lossy UTF-8 transport and binary shell input',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'toolkit-blob-'));
 try{const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();git('init','-q');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');await writeFile(join(dir,'bad'),Buffer.from([255,10]));await writeFile(join(dir,'binary-script.sh'),'printf "ok"\0\n');await writeFile(join(dir,'good'),'é🐍\n');git('add','.');git('commit','-qm','fixture');const sha=git('rev-parse','HEAD');
 assert.equal(await core.readApprovedFile(run,dir,sha,'good',2000),'é🐍\n');
 await assert.rejects(core.readApprovedFile(run,dir,sha,'bad',2000),/integrity mismatch/);
 await assert.rejects(core.runApprovedShellScript(run,dir,sha,'binary-script.sh',[],2000),/not text/);
 const mutated=async(executable,args,options)=>{const r=await run(executable,args,options);return args.includes('show')?{...r,stdout:r.stdout+'changed'}:r;};
 await assert.rejects(core.readApprovedFile(mutated,dir,sha,'good',2000),/integrity mismatch/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
