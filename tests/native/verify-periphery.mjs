// Repository-local native binary smoke test, not a Core substitute or distributed CLI.
// Supply independently trusted, executable artifacts and their SHA-256 pins.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,readFile,writeFile,mkdir,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {once} from 'node:events';
import {localCommandRunner} from '../../packages/core/dist/local-command.js';
import {verifyNativeTerminals} from './periphery-terminal-fixture.mjs';
import {command,probeTcp,waitForReadiness,within} from '../../packages/core/dist/index.js';
const version=process.env.TOOLKIT_NATIVE_KOMODO_VERSION;
assert.match(version??'',/^\d+\.\d+\.\d+$/);
const pin=async(name)=>{
 const path=process.env[`TOOLKIT_NATIVE_${name}`];const digest=process.env[`TOOLKIT_NATIVE_${name}_SHA256`];
 assert.ok(path&&isAbsolute(path));assert.match(digest??'',/^[a-f0-9]{64}$/);
 assert.equal(await realpath(path),path);
 assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'),digest);
 return path;
};
const periphery=await pin('PERIPHERY');const km=await pin('KM');
const run=localCommandRunner({maxOutputBytes:128_000});
assert.equal((await command(run,periphery,['--version'],5000)).trim(),`periphery ${version}`);
assert.equal((await command(run,km,['--version'],5000)).trim(),`komodo-cli ${version}`);
console.log(`Actual native binaries: Periphery and km ${version}`);
const work=await mkdtemp(join(tmpdir(),'toolkit-periphery-'));
let child;let done;let log='';
try{
 const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise((resolve,reject)=>socket.close(e=>e?reject(e):resolve()));
 const config=join(work,'periphery.toml');const root=join(work,'state');const home=join(work,'home');await mkdir(root);await mkdir(home);
 await writeFile(config,`root_directory = ${JSON.stringify(root)}\nport = ${port}\nbind_ip = "127.0.0.1"\nallowed_ips = ["127.0.0.1"]\nserver_enabled = true\nssl_enabled = false\npasskeys = ["local-synthetic-audit-only"]\n`,{mode:0o600});
 child=spawn(periphery,['-c',config],{cwd:work,env:{HOME:home,PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe']});
 done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
 const receive=chunk=>{log=(log+chunk.toString()).slice(-128_000);};child.stdout.on('data',receive);child.stderr.on('data',receive);
 await waitForReadiness(async remaining=>{
  assert.equal(child.exitCode,null,'Periphery exited during startup');
  if(!await probeTcp(run,'connect','127.0.0.1',port,Math.min(remaining,1000)))return false;
  const response=await fetch(`http://127.0.0.1:${port}/version`,{signal:AbortSignal.timeout(Math.min(remaining,1000)),redirect:'error'});
  return response.ok&&(await response.text()).trim()===version;
 },10000,100);
 assert.match(log,/Komodo Periphery version:/);
 assert.match(log,/Server starting on http:\/\/127\.0\.0\.1:/);
 assert.equal(await probeTcp(run,'bind','127.0.0.1',port,1000),false);
 console.log('Real isolated Periphery version endpoint, toolkit TCP/connect/readiness and occupied-port probe passed.');
 if(version==='2.3.4')await verifyNativeTerminals(port,'local-synthetic-audit-only');
 else console.log('Native terminal wire fixture NOT RUN: only the v2.3.4 wire contract has been reviewed.');
 console.log('Docker, Core HTTP API, Core Action execution and Resource Sync remain untested.');
}finally{
 try{
  if(child&&done){child.kill('SIGTERM');try{await within(()=>done,5000);}catch{child.kill('SIGKILL');await within(()=>done,5000);}}
 }finally{await rm(work,{recursive:true,force:true});}
}
