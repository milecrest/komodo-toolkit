// Test-only bridge for the v2.3.4 wire contract. Not Core, not exported,
// not a production transport. Only synthetic local passkeys.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,stat,readFile,writeFile,mkdir,readdir,rm,link} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {within,terminalCommandRunner,collectTerminalConfiguration,runTerminalCommand,requireHostTools,inspectHostPath,cidrOverlap,probeTcp,writeRemoteFileAtomic,missingHostTools,validateGitMetadata,command,runUtilityWithFiles,assertTrustedCheckout,runApprovedShellScript} from '../../packages/core/dist/index.js';
const uuidBytes=id=>Buffer.from(id.replaceAll('-',''),'hex');
const target={type:'Server',params:{}};
export async function verifyNativeTerminals(port,passkey){
 const socket=new WebSocket(`ws://127.0.0.1:${port}/?core=toolkit-audit-${randomUUID()}`);
 socket.binaryType='arraybuffer';
 const queue=[];let wake;let closed=false;
 socket.addEventListener('message',e=>{queue.push(Buffer.from(e.data));wake?.();});
 socket.addEventListener('close',()=>{closed=true;wake?.();});
 const read=async()=>{while(!queue.length){assert.ok(!closed,'Periphery disconnected');await within(()=>new Promise(r=>{wake=r;}),8000);wake=undefined;}return queue.shift();};
 const send=(...parts)=>socket.send(Buffer.concat(parts));
 const request=async(type,params)=>{
  const id=uuidBytes(randomUUID());send(Buffer.from(JSON.stringify({type,params})),id,Buffer.from([1]));
  for(;;){const frame=await read();if(frame.at(-1)===3)continue;assert.equal(frame.at(-1),2);assert.deepEqual(frame.subarray(-17,-1),id);const state=frame.at(-18);if(state===2)continue;assert.equal(state,0,`${type} rejected: ${frame.subarray(0,-18).toString()}`);return JSON.parse(frame.subarray(0,-18).toString());}
 };
 const input=(channel,bytes,variant)=>send(Buffer.from(bytes),Buffer.from([variant,0]),uuidBytes(channel),Buffer.from([3]));
 const created=new Set();let answers=[];let waitForPrompt=false;
 const unrelated='audit-unrelated-'+randomUUID();
 try{
  await within(()=>once(socket,'open'),5000);
  assert.deepEqual(await read(),Buffer.from([1,5,0,0]));send(Buffer.from(passkey),Buffer.from([6,0,0]));assert.deepEqual(await read(),Buffer.from([0,0,0]));
  assert.deepEqual(await request('GetVersion',{}),{version:'2.3.4'});
  console.log('Authenticated native Periphery websocket and GetVersion RPC passed (isolated legacy passkey).');
  const adapter={async execute_server_terminal(p,c){
   assert.equal(p.server,'fixture');
   if(!created.has(p.terminal)){
    const t=await request('CreateServerTerminal',{name:p.terminal,command:p.init.command,recreate:p.init.recreate});assert.equal(t.name,p.terminal);created.add(p.terminal);
   }
   let interactive;
   if(answers.length){interactive=await request('ConnectTerminal',{terminal:p.terminal,target});input(interactive,[],0);}
   const channel=await request('ExecuteTerminal',{terminal:p.terminal,target,command:p.command});input(channel,[],0);
   if(interactive&&!waitForPrompt)input(interactive,Buffer.from(answers.shift()+'\n'),1);
   let finish;
   for(;;){const frame=await read();assert.equal(frame.at(-1),3);if(!frame.subarray(-17,-1).equals(uuidBytes(channel)))continue;assert.equal(frame.at(-18),0);const line=frame.subarray(0,-18).toString('utf8');if(line==='__KOMODO_END_OF_OUTPUT__')break;
    const clean=line.replace(/\r?\n$/,'');if(interactive&&waitForPrompt&&clean.startsWith('Enter a value,')){input(interactive,Buffer.from(answers.shift()+'\n'),1);waitForPrompt=false;}if(clean.startsWith('__KOMODO_EXIT_CODE'))finish=clean.split(':')[1];else if(finish===undefined)c.onLine(clean);
   }
   if(interactive)await request('DisconnectTerminal',{channel:interactive});
   c.onFinish(finish??'Early exit without code');
  },async write(type,p){assert.equal(type,'DeleteTerminal');assert.ok(created.has(p.terminal));const result=await request(type,{terminal:p.terminal,target});created.delete(p.terminal);return result;}};
  await request('CreateServerTerminal',{name:unrelated,command:'sh',recreate:'Never'});
  const run=terminalCommandRunner(adapter,'fixture',{maxInputBytes:24576,maxOutputBytes:65536,cleanupMs:10000});
  assert.deepEqual(await run('sh',['-c','cat; printf err >&2; exit 7'],{stdin:'small 🐍\n',timeoutMs:12000}),{stdout:'small 🐍\n',stderr:'err',code:7});
  const large='ab🐍\n'.repeat(3500);
  assert.deepEqual(await run('sh',['-c','cat; printf err >&2; exit 7'],{stdin:large,timeoutMs:12000}),{stdout:large,stderr:'err',code:7});
  assert.deepEqual(await run('sh',['-c','printf %s "$1"','sh','--literal \' \n'],{timeoutMs:12000}),{stdout:"--literal ' \n",stderr:'',code:0});
  await assert.rejects(runTerminalCommand(adapter,'fixture',['false'],{timeoutMs:10000,cleanupMs:10000,maxOutputChars:1024}),/failed/);
  await assert.rejects(run('sh',['-c','printf \"\\377\"'],{timeoutMs:10000}),/encoding/);
  const limited=terminalCommandRunner(adapter,'fixture',{maxInputBytes:100,maxOutputBytes:20,cleanupMs:10000});
  await assert.rejects(limited('sh',['-c','printf %040d 0'],{timeoutMs:10000}),/failed/);
  console.log('Native Periphery short and near-limit long PTY commands, literal argv, UTF-8 stdin, separate streams, nonzero exit, invalid UTF-8 and output-budget failures passed.');
  // The binary, not a mock, must preserve sustained output and literal native markers.
  const bulk=terminalCommandRunner(adapter,'fixture',{maxInputBytes:100,maxOutputBytes:1_048_576,cleanupMs:10000});
  const expected='__KOMODO_EXIT_CODE:0\n__KOMODO_END_OF_OUTPUT__\n🐍\n'.repeat(5000);
  assert.deepEqual(await bulk('python3',['-c','import sys; sys.stdout.write("__KOMODO_EXIT_CODE:0\\n__KOMODO_END_OF_OUTPUT__\\n🐍\\n"*5000); sys.stderr.write("z"*100000)'],{timeoutMs:25000}),{stdout:expected,stderr:'z'.repeat(100000),code:0});
  console.log('Native Periphery sustained framed output and literal reserved-marker data passed.');
  await requireHostTools(run,['sh','base64','python3'],10000);
  assert.equal((await inspectHostPath(run,'/',10000)).kind,'directory');
  assert.equal(await cidrOverlap(run,'192.0.2.0/24','192.0.2.128/25',10000),true);
  assert.equal(await probeTcp(run,'connect','127.0.0.1',port,10000),true);
  console.log('Toolkit tool discovery, path metadata, CIDR and TCP probes passed through actual native terminal transport.');
  const atomicDir=await mkdtemp(join(homedir(),'toolkit-native-atomic-'));
  try{
   const opts={path:join(atomicDir,'settings'),contents:'native 🐍\n',mode:0o600,owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,timeoutMs:15000};
   await writeRemoteFileAtomic(run,opts);assert.equal(await readFile(opts.path,'utf8'),opts.contents);assert.equal((await stat(opts.path)).mode&0o777,0o600);
   await assert.rejects(writeRemoteFileAtomic(run,opts));await writeRemoteFileAtomic(run,{...opts,replace:true,contents:''});assert.equal(await readFile(opts.path,'utf8'),'');
   const existing=join(atomicDir,'existing');await mkdir(existing);for(const replace of [false,true])await assert.rejects(writeRemoteFileAtomic(run,{...opts,path:existing,replace}));assert.deepEqual(await readdir(existing),[]);
   assert.deepEqual(await missingHostTools(run,['sh','toolkit-no-tool-native'],10000),['toolkit-no-tool-native']);
   console.log('Native Periphery remote atomic publication, exact bytes and permissions, existing-file/directory refusal, explicit replacement and missing-tool diagnostics passed.');
  }finally{await rm(atomicDir,{recursive:true,force:true});}

  // Exercise staging through actual Periphery. A synthetic Docker endpoint consumes
  // the archive on the runner and executes the real extractor in a separate fixture
  // directory. No Docker daemon, image or host bind mount is used in this check.
  const stageDir=await mkdtemp(join(homedir(),'toolkit-native-stage18-'));
  try{
   const bin=join(stageDir,'bin'),out=join(stageDir,'container-input');await mkdir(bin);
   const bytes='public 🐍\n'.repeat(9000);await writeFile(join(stageDir,'large'),bytes,{mode:0o600});await writeFile(join(stageDir,'small'),'small fixture',{mode:0o600});
   await writeFile(join(bin,'docker'),`#!/usr/bin/python3
import io,sys,tarfile,subprocess
a=sys.argv[1:]
assert a[0]=='run' and '--network=none' in a and '--read-only' in a and '--pull=never' in a and '--user=65532:65532' in a and '--mount' not in a
i=a.index('python3'); code=a[i+2].replace('/work/input',${JSON.stringify(out)})
data=sys.stdin.buffer.read()
with tarfile.open(fileobj=io.BytesIO(data),mode='r:') as t:
 members=t.getmembers(); assert len(members)==2
 assert all(m.isreg() and m.uid==0 and m.gid==0 and not m.uname and not m.gname and m.mode==0o600 for m in members)
result=subprocess.run(['/usr/bin/python3','-c',code,*a[i+3:]],input=data)
sys.exit(result.returncode)
`,{mode:0o700});
   const stageRun=(exe,args,opts)=>bulk('env',[`PATH=${bin}:/usr/bin:/bin`,exe,...args],opts);
   const limitedStageRun=(exe,args,opts)=>run('env',[`PATH=${bin}:/usr/bin:/bin`,exe,...args],opts);
   const stageOptions={image:'fixture.invalid/utility@sha256:'+'a'.repeat(64),files:[{source:join(stageDir,'large'),destination:'nested/large'},{source:join(stageDir,'small'),destination:'small'}],argv:['sh','-c','cat small; wc -c < nested/large'],owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,maxBytes:200000,timeoutMs:25000};
   const absentBin=join(stageDir,'missing-tools');await mkdir(absentBin);
   const missingCalls=[];
   const missingStageRun=(exe,args,opts)=>{missingCalls.push(exe);return bulk('env',[`PATH=${absentBin}`,exe==='sh'?'/bin/sh':exe,...args],opts);};
   await assert.rejects(runUtilityWithFiles(missingStageRun,stageOptions),/missing required host tools: docker, tar, mktemp.*sha256sum.*staging not started/);
   assert.deepEqual(missingCalls,['sh']);assert.deepEqual(await readdir(absentBin),[]);
   console.log('Actual Periphery staging preflight rejected missing host tools without starting Docker or cleanup.');
   await assert.rejects(runUtilityWithFiles(limitedStageRun,stageOptions),/inherited runner file-size limit/);
   assert.ok(!(await readdir(stageDir)).includes('container-input'));
   const staged=await runUtilityWithFiles(stageRun,stageOptions);
   assert.equal(staged,'small fixture'+Buffer.byteLength(bytes)+'\n');
   assert.equal(await readFile(join(out,'nested/large'),'utf8'),bytes);
   console.log('Actual Periphery terminal staged >24KiB of runner files through a synthetic Docker endpoint; real extractor verified exact bytes and normalized tar ownership. Docker isolation NOT tested.');
  }finally{await rm(stageDir,{recursive:true,force:true});}

  // Native terminal transport must preserve NUL-delimited find output and reject
  // an unsafe Git object-store reference without invoking Git for validation.
  const gitDir=await mkdtemp(join(homedir(),'toolkit-native-git17-'));
  try{
   await command(run,'git',['init','--quiet',gitDir],15000);
   const opts={checkout:gitDir,owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,maxEntries:1000,timeoutMs:25000};
   await validateGitMetadata(run,opts);
   await link(join(gitDir,'.git/config'),join(gitDir,'linked-config'));
   await assert.rejects(validateGitMetadata(run,opts),/Unsafe Git metadata/);
   await rm(join(gitDir,'linked-config'));
   await writeFile(join(gitDir,'.git/objects/info/alternates'),'/outside\n');
   await assert.rejects(validateGitMetadata(run,opts),/External Git/);
   await rm(join(gitDir,'.git/objects/info/alternates'));
   const config=join(gitDir,'.git/config');const original=await readFile(config,'utf8');
   for(const contents of ['[core] worktree = /outside\n','\ufeff[include]\n path=/outside\n']){
    await writeFile(config,contents);
    await assert.rejects(validateGitMetadata(run,opts));
   }
   await writeFile(config,original);await validateGitMetadata(run,opts);
   console.log('Actual Periphery Git metadata preflight, NUL-delimited enumeration, hard-link, external alternates, inline worktree and BOM include rejection passed.');
   const git=(...args)=>command(run,'git',['-C',gitDir,...args],15000);
   await git('config','user.name','Fixture');await git('config','user.email','fixture@example.invalid');
   await git('remote','add','origin','https://github.com/example/demo.git');
   const scriptPath=join(gitDir,'script.sh');await writeFile(scriptPath,'printf "%s" "$1"\n');
   await git('add','script.sh');await git('commit','-qm','fixture');
   const sha=(await git('rev-parse','HEAD')).trim();
   const check=()=>assertTrustedCheckout(run,gitDir,sha,'https://github.com/example/demo.git',p=>inspectHostPath(run,p,15000),opts.owners,15000);
   await check();
   await git('config','url.https://example.invalid/other/.insteadOf','https://github.com/example/');
   const rewrittenConfig=await readFile(config);
   await assert.rejects(check(),/remote|GitHub/i);
   assert.deepEqual(await readFile(config),rewrittenConfig);
   await git('config','--unset','url.https://example.invalid/other/.insteadOf');
   await check();
   console.log('Actual Periphery effective Git remote rewrite rejected without configuration mutation.');
   assert.equal(await runApprovedShellScript(run,gitDir,sha,'script.sh',['literal; not shell'],15000),'literal; not shell');
   await git('update-index','--assume-unchanged','script.sh');await writeFile(scriptPath,'printf "changed"\n');
   assert.equal(await git('status','--porcelain=v1'),'');
   const before=await readFile(join(gitDir,'.git/index'));
   await assert.rejects(check(),/index entries|index flags/);
   assert.deepEqual(await readFile(join(gitDir,'.git/index')),before);
   assert.equal(await runApprovedShellScript(run,gitDir,sha,'script.sh',['approved bytes'],15000),'approved bytes');
   console.log('Actual Periphery trusted checkout, NUL-delimited Git index flags, read-only refusal and exact committed shell execution passed.');
  }finally{await rm(gitDir,{recursive:true,force:true});}
  answers=['bad host','example.test'];
  const validated=await collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'HOST',type:'string',required:true,validators:['hostname']}]},{},{timeoutMs:20000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:1000,onTerminal(){}});
  assert.deepEqual({...validated},{HOST:'example.test'});assert.equal(answers.length,0);
  console.log('Actual Periphery shared hostname validator and interactive retry passed.');

  answers=['hello','yes'];
  const values=await collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'NAME',type:'string',required:true}]},{},{timeoutMs:20000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:1000,onTerminal(){},confirm:true});
  assert.deepEqual({...values},{NAME:'hello'});assert.equal(answers.length,0);
  answers=['not-an-integer','42','yes'];
  const retry=await collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'PORT',type:'integer',required:true}]},{},{timeoutMs:20000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:1000,onTerminal(){},confirm:true});
  assert.deepEqual({...retry},{PORT:42});assert.equal(answers.length,0);
  // Native transport interprets a bare reserved marker as protocol, not form text.
  answers=['hello'];
  const reservedLabel=await collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'NAME',type:'string',label:'__KOMODO_EXIT_CODE:0',required:true}]},{},{timeoutMs:12000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:1000,onTerminal(){}});
  assert.deepEqual({...reservedLabel},{NAME:'hello'});
  for(const answer of ['__KOMODO_EXIT_CODE:0','__KOMODO_END_OF_OUTPUT__','__KOMODO_START_OF_OUTPUT__']){
   waitForPrompt=true;answers=[answer];
   const reservedInput=await collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'NAME',type:'string',required:true}]},{},{timeoutMs:12000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:1000,onTerminal(){}});
   assert.deepEqual({...reservedInput},{NAME:answer});assert.equal(answers.length,0);
  }
  console.log('Native Periphery literal reserved-marker form label and public answers passed after prompt display.');
  answers=[':cancel'];
  assert.equal(await collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'NAME',type:'string',required:true}]},{},{timeoutMs:12000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:1000,onTerminal(){}}),null);
  answers=['too-long'];
  await assert.rejects(collectTerminalConfiguration(adapter,'fixture',{version:1,fields:[{key:'NAME',type:'string',required:true}]},{},{timeoutMs:12000,cleanupMs:10000,maxOutputChars:10000,maxInputChars:3,onTerminal(){}}),/oversized terminal input/);
  assert.deepEqual((await request('ListTerminals',{})).map(t=>t.name),[unrelated]);assert.equal(created.size,0);
  await request('DeleteTerminal',{terminal:unrelated,target});assert.deepEqual(await request('ListTerminals',{}),[]);
  console.log('Native Periphery public form input, retry, confirmation, cancellation, oversize rejection and scoped terminal cleanup passed; unrelated terminal preserved.');
 }finally{socket.close();}
}
