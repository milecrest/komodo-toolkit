// Node/POSIX build-time entry point; not imported by the Action SDK.
import { spawn } from 'node:child_process';
/** Create a local argv runner with per-command byte limits and POSIX process-group timeout cleanup.
 * @param {{maxOutputBytes:number,cwd?:string}} settings
 * @returns {import('./host.js').CommandRunner}
 */
export function localCommandRunner(settings){
  if(process.platform==='win32')throw new Error('POSIX local runner required');
  const {maxOutputBytes,cwd}=settings;
  if(!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<1)throw new Error('Invalid output limit');
  return (executable,args,options)=>new Promise((resolve,reject)=>{
    if(!executable||[executable,...args].some(s=>typeof s!=='string'||s.includes('\0'))||(options.stdin!==undefined&&typeof options.stdin!=='string')||!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1||options.timeoutMs>2147483647) {reject(new Error('Invalid command'));return;}
    const child=spawn(executable,[...args],{shell:false,detached:true,stdio:['pipe','pipe','pipe'],...(cwd?{cwd}:{})});
    const stdout=[],stderr=[];let bytes=0,settled=false;
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{try{child.kill('SIGKILL');}catch{/* best effort */}}};
    const fail=(message)=>{if(settled)return;settled=true;clearTimeout(timer);kill();child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();reject(new Error(message));};
    const timer=setTimeout(()=>fail('Local command timed out; process cleanup attempted'),options.timeoutMs);
    const collect=(list,chunk)=>{if(settled)return;bytes+=chunk.length;if(bytes>maxOutputBytes)fail('Local command output limit exceeded');else list.push(chunk);};
    child.stdout.on('data',chunk=>collect(stdout,chunk));child.stderr.on('data',chunk=>collect(stderr,chunk));
    child.on('error',()=>fail('Local command failed to start'));child.stdin.on('error',()=>{/* child may close stdin without consuming it */});
    child.on('close',(code)=>{if(settled)return;settled=true;clearTimeout(timer);if(code===null){reject(new Error('Local command ended without an exit code'));return;}resolve({code,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')});});
    child.stdin.end(options.stdin??'');
  });
}
