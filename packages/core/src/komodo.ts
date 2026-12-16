import { parseStrictJson } from "./json.js";
import {dataObject,onlyKeys} from './schema.js';
import {validNativeName} from './resources.js';
import {assertPinnedImage,command,inspectDocker,type CommandRunner} from './host.js';
import { within, TimeoutError,diagnosticText,checkExclusiveTagPrefix } from './action.js';
/** Narrow adapter to the caller's native client. No connection or credentials are created here. */
export interface KomodoReader {
  read(type: 'GetVariable', params: {name:string}): Promise<unknown>;
  read(type: 'GetUpdate', params: {id:string}): Promise<unknown>;
}
export interface KomodoWriter {
  write(type: 'CreateVariable', params: {name:string;value:string;description:string;is_secret:false}): Promise<unknown>;
  write(type: 'UpdateVariableValue', params: {name:string;value:string}): Promise<unknown>;
}
function record(value: unknown): Record<string,unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : undefined;
}
/** Only confirmed, identity-specific absence; never swallow unrelated API failures. */
export function isNotFound(error: unknown, kind: string, identity: string): boolean {
  if (!identity || !kind) return false;
  const o = record(error);
  let message: unknown;
  if (o && ('status' in o || 'result' in o)) {
    if (o.status !== 404 && o.status !== 500) return false;
    message = record(o.result)?.error;
  } else if (error instanceof Error) message = error.message;
  else if (typeof error === 'string') message = error;
  else return false;
  if (typeof message !== 'string') return false;
  if (kind === 'Variable' && message === `no variable found with given name: ${identity}`) return true;
  const match = /^Did not find any (\S+) matching (.+)$/i.exec(message);
  return !!match && match[1]?.toLowerCase() === kind.toLowerCase() && match[2] === identity;
}
function checked(value: unknown): Record<string,unknown> {
  const result = record(value);
  if (!result || (typeof result.status === 'number' && result.status >= 400) || record(result.result)?.error) throw new Error('Unexpected or unsuccessful Komodo response');
  return result;
}
async function readOrdinaryVariable(client: KomodoReader, name: string, timeoutMs: number, requireNativeAbsence = false): Promise<Record<string,unknown>|null> {
  if (typeof name!=='string'||!name.trim()||/[\x00-\x1f\x7f]/.test(name)) throw new Error('Variable name required');
  let result: unknown;
  try { result = await within(() => client.read('GetVariable', { name }), timeoutMs); }
  catch (error) {
    // Guarded mutation needs evidence of a native response, not an arbitrary
    // transport exception with text that happens to match Core's absence error.
    const native = record(error);
    if ((!requireNativeAbsence || (native && (native.status===404 || native.status===500) && record(native.result))) && isNotFound(error, 'Variable', name)) return null;
    if (error instanceof TimeoutError) throw error; throw new Error('Komodo variable read failed');
  }
  const variable = checked(result);
  if (variable.name !== name || typeof variable.value !== 'string' || variable.is_secret !== false) throw new Error('Unexpected or secret variable');
  return variable;
}
export async function readVariable(client: KomodoReader, name: string, timeoutMs: number): Promise<string|null> {
  const variable=await readOrdinaryVariable(client,name,timeoutMs);
  return variable===null?null:variable.value as string;
}
/** Explicit create OR update. No automatic upsert, retries, tracking or reconciliation. */
export async function writeVariable(client: KomodoWriter & KomodoReader, name: string, value: string, mode: 'create'|'update', timeoutMs: number, description = ''): Promise<void> {
  if (typeof name!=='string'||! /^[A-Za-z_][A-Za-z0-9_]{0,499}$/.test(name)||typeof value !== 'string'||Array.from(value).length>10000||/[\uD800-\uDFFF]/u.test(value)) throw new Error('Variable name and string value required');
  if (mode !== 'create' && mode !== 'update') throw new Error('Invalid write mode');
  if (mode === 'create' && (typeof description !== 'string' || /[\uD800-\uDFFF]/u.test(description))) throw new Error('Invalid variable description');
  // Native UpdateVariableValue can also target secret variables; verify ordinary identity on update.
  if (mode === 'update') {
    if (await readVariable(client, name, timeoutMs) === null) throw new Error('Ordinary existing variable required');
  }
  let result: unknown;
  try { result = await within(() => mode === 'create' ? client.write('CreateVariable', {name,value,description,is_secret:false}) : client.write('UpdateVariableValue', {name,value}), timeoutMs); } catch (error) { if (error instanceof TimeoutError) throw error; throw new Error('Komodo variable write failed'); }
  const actual = checked(result);
  if (actual.name !== name || actual.is_secret !== false || actual.value !== value) throw new Error('Unexpected variable write response; remote change may have occurred');
}
/** A caller-owned, non-secret stable description is the identity marker. No registry or JSON metadata. */
function ownershipDescription(description: string): void {
  if(typeof description!=='string'||!description.trim()||description.trim()!==description||/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(description))throw new Error('A stable nonempty variable ownership description is required');
}
/** Read-only collision check. Missing, different or malformed ownership never grants adoption.
 * An equal description is a caller-controlled marker, not a security principal or a reference scan. */
export async function checkVariableOwnership(client:KomodoReader,name:string,description:string,timeoutMs:number):Promise<'absent'|'owned'>{
  ownershipDescription(description);
  if(typeof name!=='string'||! /^[A-Za-z_][A-Za-z0-9_]{0,499}$/.test(name))throw new Error('Invalid variable name');
  const current=await readOrdinaryVariable(client,name,timeoutMs,true);
  if(current===null)return 'absent';
  if(!Object.hasOwn(current,'description')||current.description!==description)throw new Error('Variable ownership mismatch; refusing to use existing variable');
  return 'owned';
}
/** Recommended for application-owned settings. The explicit create/update mode never changes ownership.
 * Native updates are name-based and not conditional; callers must prevent concurrent external writers. */
export async function writeOwnedVariable(client:KomodoWriter & KomodoReader,name:string,value:string,mode:'create'|'update',timeoutMs:number,description:string):Promise<void>{
  if(typeof value!=='string'||Array.from(value).length>10000||/[\uD800-\uDFFF]/u.test(value)||(mode!=='create'&&mode!=='update'))throw new Error('Invalid variable write request');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid variable write timeout');
  const deadline=performance.now()+timeoutMs;
  const left=()=>{const ms=Math.ceil(deadline-performance.now());if(ms<1)throw new TimeoutError();return ms;};
  const ownership=await checkVariableOwnership(client,name,description,left());
  if(mode==='create'&&ownership!=='absent')throw new Error('Variable already exists; explicit update required');
  if(mode==='update'&&ownership!=='owned')throw new Error('Owned existing variable required');
  let result:unknown;
  try{result=await within(()=>mode==='create'?client.write('CreateVariable',{name,value,description,is_secret:false}):client.write('UpdateVariableValue',{name,value}),left());}
  catch(error){if(error instanceof TimeoutError)throw error;throw new Error('Komodo variable write failed; remote change may have occurred');}
  const actual=checked(result);
  if(actual.name!==name||actual.is_secret!==false||actual.value!==value||!Object.hasOwn(actual,'description')||actual.description!==description)throw new Error('Unexpected owned variable write response; remote change may have occurred');
}
/** Poll only a supplied Update; never submit or cancel a deployment. */
export async function awaitUpdate(client: KomodoReader, initial: unknown, timeoutMs: number, intervalMs = 1000, signal?: AbortSignal): Promise<Record<string,unknown>> {
  return pollUpdate(client,initial,timeoutMs,intervalMs,signal,false);
}
async function pollUpdate(client:KomodoReader,initial:unknown,timeoutMs:number,intervalMs:number,signal:AbortSignal|undefined,returnFailed:boolean):Promise<Record<string,unknown>> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647 || !Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs > 2_147_483_647) throw new Error('Invalid polling budget');
  const deadline = performance.now() + timeoutMs;
  let update = checked(initial);
  // Core Update uses an ObjectId wrapper; older caller-supplied summaries may use id.
  // Never select one identity silently when the response supplies conflicting IDs.
  const updateIdentity=(item:Record<string,unknown>):string=>{
    const mongo=record(item._id)?.$oid;
    const plain=item.id;
    const valid=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&!/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(v);
    if((Object.hasOwn(item,'_id')&&!valid(mongo))||(Object.hasOwn(item,'id')&&!valid(plain))||(mongo!==undefined&&plain!==undefined&&mongo!==plain))throw new Error('Invalid or conflicting Update identity');
    const id=mongo??plain;if(!valid(id))throw new Error('Missing Update identity');return id;
  };
  const id = updateIdentity(update);
  for (;;) {
    if (signal?.aborted) throw new Error('Polling cancelled; remote operation may still be running');
    if (update.status === 'Complete') {
      if (update.success !== true && !(returnFailed && update.success === false)) throw new Error('Komodo operation failed; inspect native Update');
      return update;
    }
    if(update.status!=='Queued'&&update.status!=='InProgress')throw new Error('Invalid native Update status');
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Polling timed out; remote operation may still be running');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await within(() => new Promise<void>(resolve => { timer=setTimeout(resolve, Math.min(intervalMs, remaining)); }), Math.ceil(remaining), signal); }
    finally { clearTimeout(timer); }
    const next = deadline - performance.now();
    if (next <= 0) throw new Error('Polling timed out; remote operation may still be running');
    try { update = checked(await within(() => client.read('GetUpdate', {id}), Math.ceil(next), signal)); } catch (error) { if (error instanceof TimeoutError) throw error; if (signal?.aborted) throw new Error('Polling cancelled; remote operation may still be running'); throw new Error('Komodo Update read failed'); }
    if (updateIdentity(update) !== id) throw new Error('Unexpected Update identity');
  }
}

/** Opt-in verified polling outcome; unknown completion never authorizes cleanup. */
export type UpdateOutcome = {status:'succeeded';update:Record<string,unknown>} | {status:'failed';diagnostic:string} | {status:'unknown';diagnostic:string};
export async function awaitUpdateOutcome(client:KomodoReader,initial:unknown,timeoutMs:number,intervalMs=1000,signal?:AbortSignal):Promise<UpdateOutcome>{
  try {
    const update=await pollUpdate(client,initial,timeoutMs,intervalMs,signal,true);
    if(update.success===true)return {status:'succeeded',update};
    const logs=Array.isArray(update.logs)?update.logs:[];
    const detail=logs.filter(l=>record(l)?.success===false).slice(-5).map(l=>{const x=record(l)!;const text=typeof x.stderr==='string'&&x.stderr.trim()?x.stderr:typeof x.stdout==='string'?x.stdout:'';return (typeof x.stage==='string'?x.stage+': ':'')+text;}).join('\n');
    return {status:'failed',diagnostic:diagnosticText(detail,2000)};
  } catch {return {status:'unknown',diagnostic:'Update completion unverified; operation may still be running'};}
}

/** Validate exact caller-declared JSON structure with a supplied validator. No automatic wrapping. */
export async function readJsonVariable<T>(client:KomodoReader,name:string,timeoutMs:number,validate:(value:unknown)=>T):Promise<T|null>{
  const raw=await readVariable(client,name,timeoutMs);if(raw===null)return null;
  return validate(parseStrictJson(raw));
}
/** Resolve one exact native resource from caller-supplied results. No implicit listing or inventory. */
export function resolveResource<T extends {name:string;id?:string;_id?:{$oid:string}}>(items:readonly T[],identity:{name:string}|{id:string}):T|null{
  const byName=Object.hasOwn(identity,'name');
  if(byName===Object.hasOwn(identity,'id'))throw new Error('Exactly one resource identity required');
  const key=byName?(identity as {name:string}).name:(identity as {id:string}).id;
  if(typeof key!=='string'||!key.trim()||/[\x00-\x1f\x7f]/.test(key))throw new Error('Resource identity required');
  const matches=items.filter(r=>{
    if(r.id!==undefined&&r._id?.$oid!==undefined&&r.id!==r._id.$oid)throw new Error('Conflicting resource IDs');
    return byName?r.name===key:(r.id??r._id?.$oid)===key;
  });
  if(matches.length>1)throw new Error('Ambiguous resource identity');return matches[0]??null;
}

/** Resolve native tag references using only a caller-supplied catalog (e.g. native ListTags).
 * Do not treat an unknown ID as a tag name, or accept conflicting name/ID pairs.
 * No native requests, tag creation, ownership policy, or resource mutation. */
export function resolveTagNames(refs:readonly unknown[],catalog:readonly unknown[]):string[]{
  if(!Array.isArray(refs)||!Array.isArray(catalog))throw new Error('Expected tag arrays');
  const names=new Set<string>();const byId=new Map<string,string>();
  const valid=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
  const ids=(o:Record<string,unknown>):string|undefined=>{
    const candidates=[o.id,o.$oid,record(o._id)?.$oid].filter(v=>v!==undefined);
    if(candidates.some(v=>!valid(v))||new Set(candidates).size>1)throw new Error('Invalid or conflicting tag ID');
    return candidates[0] as string|undefined;
  };
  for(const raw of catalog){
    const tag=record(raw);if(!tag||!valid(tag.name))throw new Error('Malformed tag catalog');
    const id=ids(tag);if(!id||names.has(tag.name)||byId.has(id))throw new Error('Missing or ambiguous catalog tag');
    names.add(tag.name);byId.set(id,tag.name);
  }
  const resolved:string[]=[];
  for(const ref of refs){
    let name:string|undefined;
    if(valid(ref)){
      const byName=names.has(ref)?ref:undefined;const mapped=byId.get(ref);
      if(byName&&mapped&&byName!==mapped)throw new Error('Ambiguous tag reference');
      name=byName??mapped;
    }else{
      const o=record(ref);if(!o)throw new Error('Invalid tag reference');
      const id=ids(o);const explicit=o.name;
      if(explicit!==undefined&&(!valid(explicit)||!names.has(explicit)))throw new Error('Unknown tag name');
      const mapped=id===undefined?undefined:byId.get(id);
      if(id!==undefined&&(!mapped||(explicit!==undefined&&explicit!==mapped)))throw new Error('Unknown or conflicting tag ID');
      name=mapped??(explicit as string|undefined);
    }
    if(!name)throw new Error('Unresolved tag reference');
    resolved.push(name);
  }
  return resolved;
}
/** Select an explicitly named account from a caller-selected provider's native account list.
 * Return the same caller-owned record; never fetch or log tokens or choose a fallback account. */
export function selectProviderAccount<T extends {username?:string}>(accounts:readonly T[],username:string):T{
  if(!Array.isArray(accounts)||typeof username!=='string'||!username.trim()||/[\x00-\x1f\x7f]/.test(username))throw new Error('Explicit provider account required');
  const matches=accounts.filter(a=>a?.username===username);
  if(matches.length!==1)throw new Error('Missing or ambiguous provider account');
  return matches[0]!;
}

export interface ResourcePreflightClient {
  read(type:'GetStack',params:{stack:string}):Promise<unknown>;
  read(type:'GetDeployment',params:{deployment:string}):Promise<unknown>;
  read(type:'GetAction',params:{action:string}):Promise<unknown>;
  read(type:'GetProcedure',params:{procedure:string}):Promise<unknown>;
  read(type:'GetRepo',params:{repo:string}):Promise<unknown>;
  read(type:'GetResourceSync',params:{sync:string}):Promise<unknown>;
}
export type PreflightTarget={kind:'Stack'|'Deployment'|'Action'|'Procedure'|'Repo'|'ResourceSync';identity:{name:string}|{id:string};ownerTags?:readonly string[];exclusiveOwnerTag?:{prefix:string;tag:string};serverId?:string};
export type PreflightResult={target:PreflightTarget;status:'absent'|'owned'|'identity-only'|'conflict'|'unverifiable';reason?:string};
// Copy caller-owned declarations before issuing any native requests. An asynchronous
// adapter must not be able to remove or replace an ownership requirement mid-check.
function preflightArray(value:readonly unknown[],max:number):unknown[]{
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>max||Reflect.ownKeys(value).length!==value.length+1)throw new Error('Invalid preflight array');
  return Array.from({length:value.length},(_,i)=>{const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d?.enumerable||!('value' in d))throw new Error('Invalid preflight array entry');return d.value;});
}
/** Exact read-only preflight; ownership tags are conventions, not permissions or an atomic guard. */
export async function preflightKomodoResources(client:ResourcePreflightClient,targets:readonly PreflightTarget[],tagCatalog:readonly unknown[],timeoutMs:number):Promise<PreflightResult[]>{
  if(!Array.isArray(targets)||!targets.length||targets.length>256||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid resource preflight request');
  const deadline=performance.now()+timeoutMs;const results:PreflightResult[]=[];
  const requests=preflightArray(targets,256).map(raw=>{
    const original=raw as PreflightTarget;
    try{
      onlyKeys(dataObject(original),['kind','identity','ownerTags','exclusiveOwnerTag','serverId']);onlyKeys(dataObject(original.identity),['name','id']);
      const target={...original,identity:{...original.identity}};
      const name=Object.hasOwn(target.identity,'name');const id=Object.hasOwn(target.identity,'id');if(name===id)throw new Error('Invalid identity');const key=name?(target.identity as {name:string}).name:(target.identity as {id:string}).id;
      if(!['Stack','Deployment','Action','Procedure','Repo','ResourceSync'].includes(target.kind)||typeof key!=='string'||(name?!validNativeName(target.kind==='ResourceSync'?'resource_sync':target.kind.toLowerCase(),key):! /^[a-f0-9]{24}$/.test(key)))throw new Error('Invalid identity');
      if(target.serverId!==undefined&&(!['Stack','Deployment','Repo'].includes(target.kind)||typeof target.serverId!=='string'||! /^[a-f0-9]{24}$/.test(target.serverId)))throw new Error('Invalid or unsupported expectation');
      if(target.ownerTags!==undefined){const tags=preflightArray(target.ownerTags,4096);if(!tags.length||tags.some(t=>typeof t!=='string'||!t.trim()||/[\x00-\x1f\x7f]/.test(t)))throw new Error('Invalid ownership expectations');target.ownerTags=tags as string[];}
      if(target.exclusiveOwnerTag!==undefined){const e=dataObject(target.exclusiveOwnerTag);onlyKeys(e,['prefix','tag']);checkExclusiveTagPrefix([],target.exclusiveOwnerTag.prefix,target.exclusiveOwnerTag.tag);target.exclusiveOwnerTag={...target.exclusiveOwnerTag};}
      return {target,name,key};
    }catch{return {target:original};}
  });
  // Snapshot only data fields used by the native tag resolver. Malformed catalog
  // evidence must not establish ownership, but identity-only lookups need no catalog.
  let catalog:unknown[]|undefined;
  if(requests.some(r=>r.key!==undefined&&(r.target.ownerTags!==undefined||r.target.exclusiveOwnerTag!==undefined))){
    try{catalog=preflightArray(tagCatalog,100000).map(raw=>{const tag=dataObject(raw);return {...tag,...(tag._id===undefined?{}:{_id:{...dataObject(tag._id)}})};});resolveTagNames([],catalog);}catch{catalog=undefined;}
  }
  for(const {target,name,key} of requests){
    const failure=(reason:string):PreflightResult=>({target,status:'unverifiable',reason});
    try{
      if(key===undefined){results.push(failure('Invalid resource declaration'));continue;}
      const left=Math.ceil(deadline-performance.now());if(left<=0)throw new Error('Deadline exceeded');
      let raw:unknown;
      try{raw=await within(()=>{switch(target.kind){case 'Stack':return client.read('GetStack',{stack:key});case 'Deployment':return client.read('GetDeployment',{deployment:key});case 'Action':return client.read('GetAction',{action:key});case 'Procedure':return client.read('GetProcedure',{procedure:key});case 'Repo':return client.read('GetRepo',{repo:key});case 'ResourceSync':return client.read('GetResourceSync',{sync:key});default:throw new Error('Unsupported resource kind');}},left);}catch(e){const native=record(e);results.push(native&&(native.status===404||native.status===500)&&record(native.result)&&isNotFound(e,target.kind,key)?{target,status:'absent'}:failure('Exact native resource lookup failed'));continue;}
      const item=checked(raw),config=record(item.config);const oid=record(item._id)?.$oid;
      if(!config||typeof item.name!=='string'||typeof oid!=='string'||! /^[a-f0-9]{24}$/.test(oid)||(item.id!==undefined&&item.id!==oid)||(name?item.name!==key:oid!==key)||!Array.isArray(item.tags)){results.push(failure('Malformed or mismatched resource identity'));continue;}
      if(target.serverId!==undefined&&(config.server_id!==target.serverId||(['Stack','Deployment'].includes(target.kind)&&config.swarm_id!==undefined&&config.swarm_id!==''))){results.push({target,status:'conflict',reason:'Server identity mismatch'});continue;}
      if(target.ownerTags||target.exclusiveOwnerTag){if(catalog===undefined)throw new Error('Unverifiable tag catalog');const actual=resolveTagNames(item.tags,catalog);const exclusive=target.exclusiveOwnerTag;const owned=(target.ownerTags??[]).every(t=>actual.includes(t))&&(!exclusive||checkExclusiveTagPrefix(actual,exclusive.prefix,exclusive.tag).status==='match');results.push(owned?{target,status:'owned'}:{target,status:'conflict',reason:'Ownership tag mismatch'});}
      else results.push({target,status:'identity-only'});
    }catch{results.push(failure('Invalid declaration or unverifiable resource evidence'));}
  }return results;
}

export interface VerifiedPullClient extends KomodoReader {
  read(type:'GetVariable',params:{name:string}):Promise<unknown>;
  read(type:'GetUpdate',params:{id:string}):Promise<unknown>;
  read(type:'GetDeployment',params:{deployment:string}):Promise<unknown>;
  read(type:'GetServer',params:{server:string}):Promise<unknown>;
  execute(type:'PullDeployment',params:{deployment:string}):Promise<unknown>;
}
/** Komodo 2.3.4 direct server-mode deployment pull, not a deploy or a retry.
 * Caller must establish effective native pull CLI and selected runner reach the same Docker daemon.
 * Native registry authentication may update the host's Docker credential store. */
export async function pullDeploymentImageVerified(client:VerifiedPullClient,runner:CommandRunner,options:{deployment:{id:string}|{name:string};serverId:string;image:string;daemonEvidence:{serverId:string;pullDaemonId:string;inspectionDaemonId:string};timeoutMs:number;intervalMs?:number}):Promise<Record<string,unknown>>{
  const {deployment,serverId,image,timeoutMs,intervalMs}=options;
  if(typeof image!=='string'||typeof serverId!=='string')throw new Error('Invalid or unverifiable deployment pull request');
  assertPinnedImage(image);
  onlyKeys(dataObject(deployment),['name','id']);
  onlyKeys(dataObject(options.daemonEvidence),['serverId','pullDaemonId','inspectionDaemonId']);
  const daemonEvidence={...options.daemonEvidence};
  const byName=Object.hasOwn(deployment,'name'),key=byName?(deployment as {name:string}).name:(deployment as {id:string}).id;
  if(byName===Object.hasOwn(deployment,'id')||typeof key!=='string'||!(byName?validNativeName('deployment',key):/^[a-f0-9]{24}$/.test(key))||! /^[a-f0-9]{24}$/.test(serverId)||!daemonEvidence||daemonEvidence.serverId!==serverId||typeof daemonEvidence.pullDaemonId!=='string'||!daemonEvidence.pullDaemonId||/\s/.test(daemonEvidence.pullDaemonId)||daemonEvidence.pullDaemonId!==daemonEvidence.inspectionDaemonId||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647||(intervalMs!==undefined&&(!Number.isSafeInteger(intervalMs)||intervalMs<1||intervalMs>2147483647)))throw new Error('Invalid or unverifiable deployment pull request');
  // Resolve canonical Docker repository spelling; only normalize the Docker Hub library alias.
  const split=image.split('@');const repository=split[0]!;const segments=repository.split('/');const first=segments[0]!;
  const hasRegistry=segments.length>1&&(first.includes('.')||first.includes(':')||first==='localhost');const registry=hasRegistry?first:'docker.io';const path=hasRegistry?segments.slice(1):segments;
  if(!path.length||path.some(x=>!/^[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/.test(x))||! /^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?$/.test(registry))throw new Error('Unsupported direct image repository');
  const canonical=(ref:string):string=>{const at=ref.indexOf('@');if(at<1)return '';const repo=ref.slice(0,at);const parts=repo.split('/');const head=parts[0]!;const has=parts.length>1&&(head.includes('.')||head.includes(':')||head==='localhost');const reg=has?head:'docker.io';const names=has?parts.slice(1):parts;return `${reg}/${reg==='docker.io'&&names.length===1?'library/':''}${names.join('/')}${ref.slice(at)}`;};
  const deadline=performance.now()+timeoutMs;const left=()=>{const ms=Math.ceil(deadline-performance.now());if(ms<1)throw new Error('Pull deadline exceeded; remote operation may have occurred');return ms;};
  const safeRunner:CommandRunner=async(...args)=>{try{return await runner(...args);}catch{throw new Error('Docker runner failed');}};
  const verifyDaemon=async()=>{if((await command(safeRunner,'docker',['info','--format','{{.ID}}'],left())).trim()!==daemonEvidence.inspectionDaemonId)throw new Error('Docker daemon identity mismatch');};
  const readDeployment=async(idOrName:string)=>{let raw:unknown;try{raw=await within(()=>client.read('GetDeployment',{deployment:idOrName}),left());}catch{throw new Error('Native deployment read failed');}const item=checked(raw);const id=record(item._id)?.$oid;const config=record(item.config);const direct=record(config?.image);const params=record(direct?.params);if(typeof id!=='string'||! /^[a-f0-9]{24}$/.test(id)||(item.id!==undefined&&item.id!==id)||typeof item.name!=='string'||!config||config.server_id!==serverId||config.swarm_id!==''&&config.swarm_id!==undefined||direct?.type!=='Image'||params?.image!==image||typeof config.image_registry_account!=='string'&&config.image_registry_account!==undefined)throw new Error('Deployment image/server identity mismatch or unsupported mode');
    const account=config.image_registry_account??'';const nativeDomain=first.includes('.')?first:'docker.io';if(account!==''&&nativeDomain!==registry)throw new Error('Native registry routing differs from expected registry');return {id,name:item.name,account};};
  let issued=false;
  try{
    const initial=await readDeployment(key);if(byName?initial.name!==key:initial.id!==key)throw new Error('Deployment identity mismatch');
    const readServer=async()=>{let raw:unknown;try{raw=await within(()=>client.read('GetServer',{server:serverId}),left());}catch{throw new Error('Native server read failed');}const server=checked(raw);if(record(server._id)?.$oid!==serverId||(server.id!==undefined&&server.id!==serverId)||typeof server.name!=='string')throw new Error('Server identity mismatch');const config=record(server.config);if(!config||config.enabled!==true||(config.address!==undefined&&typeof config.address!=='string'))throw new Error('Server configuration unverifiable or disabled');return {name:server.name,address:config.address??''};};
    const beforeServer=await readServer();
    await verifyDaemon();
    const verifyUpdate=(raw:unknown):Record<string,unknown>=>{const u=checked(raw),target=record(u.target);const oid=record(u._id)?.$oid;if(typeof oid!=='string'||! /^[a-f0-9]{24}$/.test(oid)||(u.id!==undefined&&u.id!==oid)||u.operation!=='PullDeployment'||target?.type!=='Deployment'||target.id!==initial.id)throw new Error('Unexpected pull Update operation or target');return u;};
    issued=true;let rawStart:unknown;try{rawStart=await within(()=>client.execute('PullDeployment',{deployment:initial.id}),left());}catch{throw new Error('Native image pull request failed');}const start=verifyUpdate(rawStart);
    // Reuse awaitUpdate while checking every subsequent response, not only the final Update.
    const startedId=record(start._id)?.$oid;
    let last=start;const pollClient:KomodoReader={read:((type:'GetVariable'|'GetUpdate',params:{name:string}|{id:string})=>{if(type==='GetUpdate'&&'id' in params)return client.read('GetUpdate',params).then(raw=>{const next=verifyUpdate(raw);if(record(next._id)?.$oid!==startedId)throw new Error('Unexpected pull Update identity');last=next;return next;});throw new Error('Unexpected pull polling request');}) as KomodoReader['read']};
    let final:Record<string,unknown>;try{final=await awaitUpdate(pollClient,start,left(),intervalMs??1000);}catch(e){const logs=last.status==='Complete'&&last.success===false&&Array.isArray(last.logs)?last.logs:[];const failed=logs.filter(l=>record(l)?.success===false);const diagnosticLogs=failed.length?failed:logs.filter(l=>{const x=record(l);return x&&!Object.hasOwn(x,'success')&&typeof x.stderr==='string'&&!!x.stderr.trim();});const text=diagnosticLogs.slice(-5).map(l=>{const x=record(l);const detail=typeof x?.stderr==='string'&&x.stderr.trim()?x.stderr:typeof x?.stdout==='string'?x.stdout:'';return detail&&typeof x?.stage==='string'?x.stage+': '+detail:detail;}).filter(Boolean).join('\n');throw new Error(`Pull verification failed${text?': '+diagnosticText(text,1024):''}`);}
    const after=await readDeployment(initial.id);if(after.id!==initial.id||after.name!==initial.name||after.account!==initial.account)throw new Error('Deployment changed during pull');
    const afterServer=await readServer();if(afterServer.name!==beforeServer.name||afterServer.address!==beforeServer.address)throw new Error('Server identity changed during pull');
    await verifyDaemon();const info=await inspectDocker(safeRunner,'image',image,left());if(!Array.isArray(info.RepoDigests)||!info.RepoDigests.some(x=>typeof x==='string'&&canonical(x)===canonical(image)))throw new Error('Expected repository digest unavailable on verified daemon');await verifyDaemon();return final;
  }catch(e){const msg=e instanceof Error?diagnosticText(e.message,1536):'Unverifiable pull failure';throw new Error(msg+(issued?'; native pull may have occurred':''));}
}
