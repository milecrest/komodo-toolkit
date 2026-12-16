import { parseStrictJson } from './json.js';
import {gitBlobHash} from './git-blob.js';
import { relativePath } from './manifest.js';
export type CommandResult={code:number;stdout:string;stderr:string};
/** Runner must execute argv directly, bound output/time and terminate its own processes where possible. */
export type CommandRunner=(executable:string,args:readonly string[],options:{timeoutMs:number;stdin?:string})=>Promise<CommandResult>;
export async function command(runner:CommandRunner,executable:string,args:readonly string[],timeoutMs:number,stdin?:string):Promise<string>{
  if(!executable||[executable,...args].some(v=>typeof v!=='string'||v.includes('\0'))||(stdin!==undefined&&typeof stdin!=='string')||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>2_147_483_647)throw new Error('Invalid command request');
  const r=await runner(executable,args,{timeoutMs,...(stdin===undefined?{}:{stdin})});
  if(!Number.isInteger(r.code)||typeof r.stdout!=='string'||typeof r.stderr!=='string'||r.code!==0)throw new Error('Host command failed');
  return r.stdout;
}
export function absoluteHostPath(value:unknown):asserts value is string{
  if(typeof value!=='string'||!value.startsWith('/')||value==='/'||value.split('/').slice(1).some(s=>!s||s==='.'||s==='..'||/[\x00-\x1f\x7f,:\\]/.test(s)))throw new Error('Unsafe absolute host path');
}
export function pathsOverlap(a:string,b:string):boolean{absoluteHostPath(a);absoluteHostPath(b);return a===b||a.startsWith(b+'/')||b.startsWith(a+'/');}
/** POSIX metadata check from a trusted lstat/realpath adapter; mode checks alone do not certify ACLs. */
export type PathInfo={canonical:string;kind:'directory'|'file'|'symlink'|'other';uid:number;mode:number};
export async function assertProtectedPath(path:string,inspect:(path:string)=>Promise<PathInfo>,owners:readonly number[],kind:'directory'|'file'='directory'):Promise<void>{
  absoluteHostPath(path); if(!Array.isArray(owners)||!owners.length||[...owners].some(n=>!Number.isSafeInteger(n)||n<0))throw new Error('Invalid trusted owners');
  const trustedOwners=[...owners];
  const segments=path.split('/').slice(1);
  for(let i=0;i<=segments.length;i++){
    const p=i===0?'/':'/'+segments.slice(0,i).join('/');const info=await inspect(p);
    if(info.canonical!==p||info.kind!==(i===segments.length?kind:'directory')||!trustedOwners.includes(info.uid)||!Number.isSafeInteger(info.mode)||info.mode<0||info.mode>0o7777||(info.mode&0o022)!==0)throw new Error('Unprotected path or ancestor');
  }
}
export async function chooseCompose(runner:CommandRunner,timeoutMs:number):Promise<readonly string[]>{
  // Only use explicit capability probes. Does not change Docker configuration.
  try{await command(runner,'docker',['compose','version'],timeoutMs);return ['docker','compose'];}catch{await command(runner,'docker-compose',['version'],timeoutMs);return ['docker-compose'];}
}
export async function inspectDocker(runner:CommandRunner,kind:'container'|'image'|'network',id:string,timeoutMs:number):Promise<Record<string,unknown>>{
  if(!['container','image','network'].includes(kind)||!id||id.startsWith('-')||/\s|\0/.test(id))throw new Error('Invalid Docker inspection target');
  const data:unknown=parseStrictJson(await command(runner,'docker',[kind,'inspect',id],timeoutMs));
  if(!Array.isArray(data)||data.length!==1||!data[0]||typeof data[0]!=='object'||Array.isArray(data[0]))throw new Error('Unexpected Docker inspection result');
  return data[0];
}
export function assertPinnedImage(image:string):void{if(!/^[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(image))throw new Error('Immutable image digest required');}
export type UtilityMount={source:string;target:string};
/** Read-only explicit mounts only. No daemon socket, device, host root, or writable mount. Caller verifies canonical host paths and contents. */
export function utilityArgs(image:string,argv:readonly string[],mounts:readonly UtilityMount[]=[]):string[]{
  assertPinnedImage(image);if(!Array.isArray(argv)||!argv.length||typeof argv[0]!=='string'||!argv[0]||argv[0].startsWith('-')||[...argv].some(a=>typeof a!=='string'||a.includes('\0')))throw new Error('Invalid utility arguments');
  const args=['run','--rm','-i','--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532','--pids-limit=64','--memory=256m','--tmpfs','/work:rw,noexec,nosuid,nodev,size=64m,mode=1777','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777','--workdir=/work'];
  const targets:string[]=[];
  for(const m of mounts){if(!m||typeof m!=='object')throw new Error('Invalid utility mount');absoluteHostPath(m.source);absoluteHostPath(m.target);if(m.source.includes('"')||m.target.includes('"')||!m.target.startsWith('/input/')||targets.some(t=>pathsOverlap(t,m.target))||/(^|\/)(docker\.sock|podman\.sock)(\/|$)/.test(m.source)||['/proc','/sys','/dev','/run','/var/run'].some(p=>pathsOverlap(p,m.source)))throw new Error('Unsafe utility mount');targets.push(m.target);args.push('--mount',`type=bind,src=${m.source},dst=${m.target},readonly`);}
  return [...args,image,...argv];
}
/** Disposable stdin utility operation. On failure attempt cleanup only of our uniquely labelled container.
 * A timed-out Docker create can finish late; errors identify the name for manual inspection. */
export async function runUtility(runner:CommandRunner,image:string,argv:readonly string[],timeoutMs:number,stdin?:string,mounts:readonly UtilityMount[]=[]):Promise<string>{
  const args=utilityArgs(image,argv,mounts);if(stdin!==undefined&&typeof stdin!=='string')throw new Error('Invalid utility input');if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2_147_483_647)throw new Error('Invalid utility timeout');
  const name='toolkit-'+crypto.randomUUID();const label='io.komodo-toolkit.operation';
  try{return await command(runner,'docker',['run','--name',name,'--label',`${label}=${name}`,...args.slice(1)],timeoutMs,stdin);}catch{
    try{const cleanupBudget=Math.min(timeoutMs,10_000);const info=await inspectDocker(runner,'container',name,cleanupBudget);const labels=(info.Config as {Labels?:Record<string,unknown>}|undefined)?.Labels;
      if(info.Name!==`/${name}`||labels?.[label]!==name)throw new Error('Container ownership mismatch');
      await command(runner,'docker',['rm','--force',name],cleanupBudget);
    }catch{throw new Error(`Utility operation failed; cleanup unconfirmed (${name})`);}
    throw new Error(`Utility operation failed; owned container removal requested (${name})`);
  }
}
export async function readApprovedFile(runner:CommandRunner,checkout:string,sha:string,path:string,timeoutMs:number):Promise<string>{
  absoluteHostPath(checkout);relativePath(path);if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))throw new Error('Full approved revision required');
  const actual=(await command(runner,'git',['--no-replace-objects','-C',checkout,'rev-parse','--verify',`${sha}^{commit}`],timeoutMs)).trim();if(actual!==sha)throw new Error('Revision identity mismatch');
  const tree=(await command(runner,'git',['--no-replace-objects','-C',checkout,'ls-tree','--full-tree',sha,'--',path],timeoutMs)).trimEnd();
  const blob=/^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t/.exec(tree)?.[1];
  if(!blob||blob.length!==sha.length||tree.slice(tree.indexOf('\t')+1)!==path)throw new Error('Approved path is not a regular tracked file');
  const text=await command(runner,'git',['--no-replace-objects','-C',checkout,'show',`${sha}:${path}`],timeoutMs);
  // The runner exposes UTF-8 text. Reconstruct the Git blob hash to fail closed on decoding changes,
  // truncation, or transport-added bytes instead of claiming that modified text is the approved blob.
  const actualBlob=await gitBlobHash(new TextEncoder().encode(text),blob.length===40?'SHA-1':'SHA-256');
  if(actualBlob!==blob)throw new Error('Approved blob text integrity mismatch');return text;
}
/** Strict GitHub HTTPS/SSH identity, ignoring credentials but not host, path or port. */
export function githubRemoteIdentity(remote:string):string{
  const value=remote.trim();let path:string;
  const scp=/^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i.exec(value);
  if(scp)path=scp[1]!;else{let u:URL;try{u=new URL(value);}catch{throw new Error('Invalid GitHub remote');}if(!['https:','ssh:'].includes(u.protocol)||u.hostname!=='github.com'||u.port||u.search||u.hash||(u.protocol==='ssh:'&&(u.username!=='git'||u.password)))throw new Error('Invalid GitHub remote');path=u.pathname.slice(1);}
  path=path.replace(/\.git$/,'');if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)||path.split('/').some(s=>s==='.'||s==='..'))throw new Error('Invalid GitHub repository identity');return 'github.com/'+path.toLowerCase();
}

/** Opt-in version selection; does not alter historical chooseCompose behavior. */
export async function chooseCompatibleCompose(runner:CommandRunner,options:{mode:'auto'|'plugin'|'standalone';minimumVersion:string;timeoutMs:number;respectPeriphery?:boolean;legacyCompose?:boolean}):Promise<readonly string[]>{
  function parse(v:string):number[]{if(typeof v!=='string')throw new Error('Invalid Compose version');const m=/^v?(\d+)\.(\d+)\.(\d+)(?:\+[-.A-Za-z0-9]+)?$/.exec(v);if(!m)throw new Error('Invalid Compose version');const n=m.slice(1).map(Number);if(n.some(x=>!Number.isSafeInteger(x)))throw new Error('Invalid Compose version');return n;}
  const minimum=parse(options.minimumVersion);let mode=options.mode;
  if(!['auto','plugin','standalone'].includes(mode)||(options.respectPeriphery!==undefined&&typeof options.respectPeriphery!=='boolean'))throw new Error('Invalid Compose selection');
  if(options.respectPeriphery){if(typeof options.legacyCompose!=='boolean')throw new Error('Effective Periphery Compose setting required');const wanted=options.legacyCompose?'standalone':'plugin';if(mode!=='auto'&&mode!==wanted)throw new Error('Compose selection conflicts with Periphery');mode=wanted;}
  const deadline=performance.now()+options.timeoutMs;if(!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1||options.timeoutMs>2147483647)throw new Error('Invalid Compose timeout');
  const candidates:string[][]=[];if(mode!=='standalone')candidates.push(['docker','compose']);if(mode!=='plugin')candidates.push(['docker-compose']);
  for(const cmd of candidates){
    try{const remaining=Math.ceil(deadline-performance.now());const version=parse((await command(runner,cmd[0]!,[...cmd.slice(1),'version','--short'],remaining)).trim());const first=version.findIndex((v,i)=>v!==minimum[i]);if(first>=0&&version[first]!<minimum[first]!)throw new Error('Unsupported Compose version');return cmd;}catch{if(mode!=='auto')throw new Error('Selected Compose implementation unavailable or incompatible');}
  }throw new Error('No compatible Docker Compose implementation');
}
