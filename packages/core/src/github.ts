import {gitBlobHash} from './git-blob.js';
import {within} from './action.js';
import {parseStrictJson} from './json.js';
import {dataObject} from './schema.js';
export type PullTarget={repository:string;head:string;base:string};
export type PullText={title:string;body:string};
export type PullInfo={number:number;url:string};
export type GitHubOptions={token:string;timeoutMs:number;maxResponseBytes:number;fetch?:typeof fetch};
function branch(value:string):void{
  if(typeof value!=='string'||!value||value.length>255||! /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value)||value.includes('..')||value.split('/').some(s=>!s||s.startsWith('.')||s.endsWith('.')||s.endsWith('.lock')))throw new Error('Invalid branch name');
}
function target(t:PullTarget):string{
  if(typeof t.repository!=='string'||! /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(t.repository)||t.repository.endsWith('/.')||t.repository.endsWith('/..'))throw new Error('Invalid GitHub repository');branch(t.head);branch(t.base);if(t.head===t.base)throw new Error('Head and base must differ');return `https://api.github.com/repos/${t.repository}`;
}
async function request(url:string,options:GitHubOptions,method:'GET'|'POST'|'PATCH'='GET',body?:unknown):Promise<unknown>{
  if(typeof options.token!=='string'||!options.token||/[\x00-\x20\x7f]/.test(options.token)||!Number.isSafeInteger(options.maxResponseBytes)||options.maxResponseBytes<1||options.maxResponseBytes>1_048_576)throw new Error('Invalid GitHub request options');
  const controller=new AbortController();
  try{return await within(async()=>{
    let res:Response;try{res=await (options.fetch??fetch)(url,{method,redirect:'error',signal:controller.signal,headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${options.token}`,'Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28'},...(body===undefined?{}:{body:JSON.stringify(body)})});}catch{throw new Error('GitHub request failed; remote write may have occurred');}
    if(!res.ok){try{await res.body?.cancel();}catch{/* Keep the HTTP error; never expose a transport cancellation error. */}throw new Error(`GitHub request failed (HTTP ${res.status})`);}
    if(!res.body)throw new Error('Missing GitHub response');const reader=res.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});let size=0;let text='';
    try{for(;;){let part:ReadableStreamReadResult<Uint8Array>;try{part=await reader.read();}catch{throw new Error('GitHub response stream failed');}if(part.done)break;size+=part.value.byteLength;if(size>options.maxResponseBytes)throw new Error('GitHub response limit exceeded');try{text+=decoder.decode(part.value,{stream:true});}catch{throw new Error('GitHub response is not UTF-8');}}try{text+=decoder.decode();}catch{throw new Error('GitHub response is not UTF-8');}}finally{reader.releaseLock();}
    return parseStrictJson(text);
  },options.timeoutMs);}finally{controller.abort();}
}
function sameRepo(raw:unknown,repo:string):boolean {return !!raw&&typeof raw==='object'&&typeof (raw as {full_name?:unknown}).full_name==='string'&&(raw as {full_name:string}).full_name.toLowerCase()===repo.toLowerCase();}
function pull(raw:unknown,t:PullTarget):PullInfo{
  const r=dataObject(raw),head=dataObject(r.head),base=dataObject(r.base);
  if(r.state!=='open'||head.ref!==t.head||base.ref!==t.base||!sameRepo(head.repo,t.repository)||!sameRepo(base.repo,t.repository)||typeof r.number!=='number'||!Number.isSafeInteger(r.number)||r.number<1)throw new Error('Pull request identity mismatch');
  const url=`https://github.com/${t.repository}/pull/${r.number}`;
  if(typeof r.html_url!=='string'||r.html_url.toLowerCase()!==url.toLowerCase())throw new Error('Pull request URL mismatch');return {number:r.number,url};
}
// Capture the originally authorized fields, including structurally typed callers.
function pullTargetSnapshot({repository,head,base}:PullTarget):PullTarget{return {repository,head,base};}
function optionsSnapshot({token,timeoutMs,maxResponseBytes,fetch}:GitHubOptions):GitHubOptions{return {token,timeoutMs,maxResponseBytes,...(fetch===undefined?{}:{fetch})};}
/** Same-repository open PR only. Fail on ambiguity or truncated results; no cross-fork approval assumptions. */
export async function findOpenPull(t:PullTarget,options:GitHubOptions):Promise<PullInfo|null>{
  t=pullTargetSnapshot(t);options=optionsSnapshot(options);
  const root=target(t);const q=new URLSearchParams({state:'open',head:`${t.repository.split('/')[0]}:${t.head}`,base:t.base,per_page:'100'});
  const list=await request(`${root}/pulls?${q}`,options);if(!Array.isArray(list)||list.length>=100)throw new Error('Unexpected or truncated pull request results');
  if(list.length>1)throw new Error('Ambiguous open pull requests');return list.length?pull(list[0],t):null;
}
function textBody(text:PullText):PullText{if(typeof text.title!=='string'||!text.title.trim()||typeof text.body!=='string')throw new Error('Invalid pull request text');return {title:text.title,body:text.body};}
/** Explicit create; no automatic upsert, branch creation, approval, or merge. */
export async function createPull(t:PullTarget,text:PullText,options:GitHubOptions):Promise<PullInfo>{t=pullTargetSnapshot(t);options=optionsSnapshot(options);return pull(await request(`${target(t)}/pulls`,options,'POST',{...textBody(text),head:t.head,base:t.base}),t);}
/** Explicit edit of title/body only after verifying the selected open PR. */
export async function updatePull(t:PullTarget,number:number,text:PullText,options:GitHubOptions):Promise<PullInfo>{
  t=pullTargetSnapshot(t);options=optionsSnapshot(options);
  if(!Number.isSafeInteger(number)||number<1)throw new Error('Invalid pull request number');const url=`${target(t)}/pulls/${number}`;const body=textBody(text);
  if(pull(await request(url,options),t).number!==number)throw new Error('Pull request number mismatch');
  const result=pull(await request(url,options,'PATCH',body),t);if(result.number!==number)throw new Error('Pull request number mismatch; remote write may have occurred');return result;
}

// Exact Git object reads. Never follow URLs returned by the API.
function repoRoot(repository:string):string {
  if(typeof repository!=='string'||!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repository)||/\/(?:\.|\.\.)$/.test(repository))throw new Error('Invalid GitHub repository');
  return `https://api.github.com/repos/${repository}`;
}
function sha40(value:unknown):string {if(typeof value!=='string'||! /^[a-f0-9]{40}$/.test(value))throw new Error('Full GitHub object SHA required');return value;}
function pathParts(path:string):string[]{if(typeof path!=='string'||!path||path.length>4096||path.split('/').some(p=>!p||p==='.'||p==='..'||/[\\\x00-\x1f\x7f\uD800-\uDFFF]/u.test(p)))throw new Error('Invalid GitHub file path');return path.split('/');}
function boundedReads(options:GitHubOptions){if(!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1||options.timeoutMs>2147483647)throw new Error('Invalid GitHub read timeout');const pinned={...options};const deadline=performance.now()+pinned.timeoutMs;let count=0;return (url:string)=>{const left=Math.ceil(deadline-performance.now());if(left<=0||++count>1024)throw new Error('GitHub read budget exceeded');return request(url,{...pinned,timeoutMs:left});};}
export async function resolveGitHubBranch(repository:string,name:string,options:GitHubOptions):Promise<string>{
  const root=repoRoot(repository);branch(name);const result=dataObject(await boundedReads(options)(`${root}/git/ref/heads/${name.split('/').map(encodeURIComponent).join('/')}`));const object=dataObject(result.object);
  if(result.ref!==`refs/heads/${name}`||object.type!=='commit')throw new Error('GitHub branch identity mismatch');return sha40(object.sha);
}
type TreeEntry={path:string;sha:string;mode:string;type:string;size?:number};
async function commitTree(root:string,sha:string,get:(url:string)=>Promise<unknown>):Promise<string>{const c=dataObject(await get(`${root}/git/commits/${sha40(sha)}`));if(c.sha!==sha)throw new Error('GitHub commit identity mismatch');return sha40(dataObject(c.tree).sha);}
async function treeEntries(root:string,sha:string,get:(url:string)=>Promise<unknown>):Promise<TreeEntry[]>{const t=dataObject(await get(`${root}/git/trees/${sha}`));if(t.sha!==sha||t.truncated!==false||!Array.isArray(t.tree))throw new Error('Incomplete or wrong GitHub tree');const seen=new Set<string>();return t.tree.map(raw=>{const e=dataObject(raw);if(typeof e.path!=='string'||pathParts(e.path).length!==1||seen.has(e.path)||typeof e.mode!=='string'||typeof e.type!=='string')throw new Error('Invalid GitHub tree entry');seen.add(e.path);if(!((e.mode==='040000'&&e.type==='tree')||(['100644','100755','120000'].includes(e.mode)&&e.type==='blob')||(e.mode==='160000'&&e.type==='commit')))throw new Error('Unsupported GitHub tree entry');if(e.type==='blob'&&(typeof e.size!=='number'||!Number.isSafeInteger(e.size)||e.size<0))throw new Error('Invalid blob size');return {path:e.path,sha:sha40(e.sha),mode:e.mode,type:e.type,...(typeof e.size==='number'?{size:e.size}:{})};});}
async function resolveTreePath(root:string,tree:string,parts:string[],get:(url:string)=>Promise<unknown>):Promise<TreeEntry>{let entry:TreeEntry|undefined;for(let i=0;i<parts.length;i++){entry=(await treeEntries(root,tree,get)).find(e=>e.path===parts[i]);if(!entry)throw new Error('GitHub path missing');if(i<parts.length-1){if(entry.type!=='tree')throw new Error('GitHub path ancestor is not a tree');tree=entry.sha;}}return entry!;}
function regular(e:TreeEntry):boolean{return e.type==='blob'&&['100644','100755'].includes(e.mode);}
/** Exact regular UTF-8 file, including empty files. Non-UTF-8 is rejected. */
export async function readGitHubFileAtCommit(repository:string,sha:string,path:string,options:GitHubOptions):Promise<string>{const root=repoRoot(repository),parts=pathParts(path),maxBytes=options.maxResponseBytes,get=boundedReads(options);const e=await resolveTreePath(root,await commitTree(root,sha,get),parts,get);if(!regular(e)||e.size!>maxBytes)throw new Error('GitHub path is not a bounded regular file');const b=dataObject(await get(`${root}/git/blobs/${e.sha}`));if(b.sha!==e.sha||b.size!==e.size||b.encoding!=='base64'||typeof b.content!=='string')throw new Error('GitHub blob identity or encoding mismatch');const encoded=b.content.replace(/[\r\n]/g,'');if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new Error('Invalid GitHub blob encoding');const decoded=atob(encoded);const bytes=Uint8Array.from(decoded,c=>c.charCodeAt(0));if(bytes.length!==e.size||btoa(decoded)!==encoded)throw new Error('GitHub blob size mismatch');const actual=await gitBlobHash(bytes,'SHA-1');if(actual!==e.sha)throw new Error('GitHub blob integrity mismatch');try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw new Error('GitHub blob is not UTF-8');}}
/** Complete bounded enumeration of regular files; unsafe entries fail rather than silently disappear. */
export async function listGitHubFilesAtCommit(repository:string,sha:string,directory:string,options:GitHubOptions):Promise<string[]>{const root=repoRoot(repository),parts=directory===''?[]:pathParts(directory),get=boundedReads(options);let tree=await commitTree(root,sha,get);if(parts.length){const e=await resolveTreePath(root,tree,parts,get);if(e.type!=='tree')throw new Error('GitHub directory is not a tree');tree=e.sha;}const files:string[]=[];const visit=async(id:string,prefix:string,depth:number):Promise<void>=>{if(depth>64)throw new Error('GitHub tree depth limit');for(const e of await treeEntries(root,id,get)){const p=prefix+e.path;if(e.type==='tree')await visit(e.sha,p+'/',depth+1);else {if(!regular(e))throw new Error('Unsupported non-regular GitHub entry');if(files.length>=10000)throw new Error('GitHub file listing limit');files.push(p);}}};await visit(tree,directory?directory+'/':'',0);return files.sort();}
