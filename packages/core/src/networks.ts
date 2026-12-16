import {command,inspectDocker,type CommandRunner} from './host.js';
import {cidrBits,ipBits,overlaps} from './network-data.js';
import {dataObject,onlyKeys} from './schema.js';
export type NetworkExpectation={driver?:string;internal?:boolean;subnets?:readonly string[];enableIPv6?:boolean;attachable?:boolean};
export type NetworkEvidence={id:string;name:string;driver:string;internal:boolean;enableIPv6:boolean;attachable:boolean;subnets:string[];gateways:string[]};
const validId=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
// Snapshot data-only declarations before asynchronous inspection. Sparse arrays,
// accessors and inherited fields cannot silently omit a required comparison.
function arrayCopy<T>(value:readonly T[],max:number):T[]{
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>max||Reflect.ownKeys(value).length!==value.length+1)throw new Error('Invalid network declaration array');
  const result:T[]=[];for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d?.enumerable||!('value' in d))throw new Error('Invalid network declaration entry');result.push(d.value as T);}return result;
}
function expectation(value:NetworkExpectation):NetworkExpectation{
  onlyKeys(dataObject(value),['driver','internal','subnets','enableIPv6','attachable']);
  const copy={...value};
  if(copy.driver!==undefined&&(typeof copy.driver!=='string'||!copy.driver)||[copy.internal,copy.enableIPv6,copy.attachable].some(x=>x!==undefined&&typeof x!=='boolean'))throw new Error('Invalid network expectation');
  if(copy.subnets!==undefined){copy.subnets=arrayCopy(copy.subnets,4096);for(const subnet of copy.subnets)cidrBits(subnet);}
  return copy;
}
function budget(timeoutMs:number){if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid network timeout');const deadline=performance.now()+timeoutMs;return ()=>{const left=Math.ceil(deadline-performance.now());if(left<1)throw new Error('Network verification deadline exceeded');return left;};}
async function daemon(r:CommandRunner,expected:string,left:()=>number){if(typeof expected!=='string'||!expected||/\s/.test(expected))throw new Error('Expected Docker daemon ID required');if((await command(r,'docker',['info','--format','{{.ID}}'],left())).trim()!==expected)throw new Error('Docker daemon identity mismatch');}
async function inspect(r:CommandRunner,id:string,left:()=>number):Promise<NetworkEvidence>{
  if(typeof id!=='string'||(!validId(id)&&(!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)||/^[a-f0-9]{1,63}$/.test(id))))throw new Error('Exact Docker network name or full ID required');
  const d=await inspectDocker(r,'network',id,left());if(!validId(d.Id)||typeof d.Name!=='string'||(validId(id)?d.Id!==id:d.Name!==id)||typeof d.Driver!=='string'||!['bridge','overlay','macvlan','ipvlan','host','null'].includes(d.Driver)||typeof d.Internal!=='boolean'||typeof d.EnableIPv6!=='boolean'||typeof d.Attachable!=='boolean')throw new Error('Malformed or unknown network identity/properties');
  const ipam=d.IPAM as {Config?:unknown;Driver?:unknown}|undefined;const config=ipam?.Config;const noIpam=(d.Driver==='host'&&d.Name==='host')||(d.Driver==='null'&&d.Name==='none');if(!ipam||(ipam.Driver!==undefined&&ipam.Driver!=='default'&&!(noIpam&&ipam.Driver==='null'))||(!Array.isArray(config)&&!(noIpam&&config===null)))throw new Error('Unverifiable network IPAM');const subnets:string[]=[];const gateways:string[]=[];
  for(const raw of (config??[]) as unknown[]){if(!raw||typeof raw!=='object'||typeof (raw as {Subnet?:unknown}).Subnet!=='string')throw new Error('Malformed network subnet');const item=raw as {Subnet:string;Gateway?:unknown};const subnet=cidrBits(item.Subnet);subnets.push(item.Subnet);if(item.Gateway!==undefined&&item.Gateway!==''){if(typeof item.Gateway!=='string')throw new Error('Malformed network gateway');const g=ipBits(item.Gateway);if(g.family!==subnet.family||g.bits>>BigInt(g.width-subnet.prefix)!==subnet.bits>>BigInt(subnet.width-subnet.prefix))throw new Error('Network gateway outside subnet');gateways.push(item.Gateway);}}
  if(!noIpam&&!subnets.length)throw new Error('Missing network subnets');return {id:d.Id,name:d.Name,driver:d.Driver,internal:d.Internal,enableIPv6:d.EnableIPv6,attachable:d.Attachable,subnets,gateways};
}
function check(n:NetworkEvidence,e:NetworkExpectation){for(const k of Object.keys(e)){if(!['driver','internal','subnets','enableIPv6','attachable'].includes(k))throw new Error('Unsupported network expectation');}for(const k of ['driver','internal','enableIPv6','attachable'] as const)if(e[k]!==undefined&&e[k]!==n[k])throw new Error('Network property mismatch: '+k);if(e.subnets!==undefined){if(!Array.isArray(e.subnets))throw new Error('Invalid expected subnets');const key=(x:string)=>{const v=cidrBits(x);return `${v.family}:${v.bits}:${v.prefix}`;};if(JSON.stringify(e.subnets.map(key).sort())!==JSON.stringify(n.subnets.map(key).sort()))throw new Error('Network subnet mismatch');}}
/** Fresh read-only network evidence, no cached ListNetworks and no Python. */
export async function verifyDockerNetwork(runner:CommandRunner,options:{network:string;expectedDaemonId:string;expect:NetworkExpectation;timeoutMs:number}):Promise<NetworkEvidence>{const {network,expectedDaemonId,timeoutMs}=options;const expect=expectation(options.expect);const left=budget(timeoutMs);await daemon(runner,expectedDaemonId,left);const n=await inspect(runner,network,left);check(n,expect);await daemon(runner,expectedDaemonId,left);return n;}
/** Point-in-time conflict check. Any incomplete/malformed evidence throws; an empty result is not a reservation. */
export async function findDockerNetworkConflicts(runner:CommandRunner,options:{proposed:readonly string[];expectedDaemonId:string;exclude?:readonly {id:string;expect:NetworkExpectation}[];timeoutMs:number}):Promise<{networkId:string;networkName:string;proposed:string;existing:string}[]>{
  const {expectedDaemonId,timeoutMs}=options;const proposed=arrayCopy(options.proposed,128);if(!proposed.length)throw new Error('Invalid proposed subnet list');const wanted=proposed.map(cidrBits);const exclusions=arrayCopy(options.exclude??[],4096).map(x=>{onlyKeys(dataObject(x),['id','expect']);if(!validId(x.id))throw new Error('Invalid network exclusion ID');return {id:x.id,expect:expectation(x.expect)};});if(new Set(exclusions.map(x=>x.id)).size!==exclusions.length)throw new Error('Invalid network exclusions');const left=budget(timeoutMs);await daemon(runner,expectedDaemonId,left);
  const list=async()=>{const raw=(await command(runner,'docker',['network','ls','--no-trunc','--format','{{.ID}}'],left())).trim();const ids=raw?raw.split('\n'):[];if(!ids.length||ids.length>4096||ids.some(x=>!validId(x))||new Set(ids).size!==ids.length)throw new Error('Incomplete or invalid Docker network enumeration');return ids.sort();};
  const ids=await list();if(exclusions.some(x=>!ids.includes(x.id)))throw new Error('Excluded network not verified');const result:{networkId:string;networkName:string;proposed:string;existing:string}[]=[];
  for(const id of ids){const n=await inspect(runner,id,left);const excluded=exclusions.find(x=>x.id===id);if(excluded){check(n,excluded.expect);continue;}for(const s of n.subnets){const existing=cidrBits(s);for(let i=0;i<wanted.length;i++)if(overlaps(wanted[i]!,existing))result.push({networkId:id,networkName:n.name,proposed:proposed[i]!,existing:s});}}
  if(JSON.stringify(await list())!==JSON.stringify(ids))throw new Error('Docker network set changed during inspection');await daemon(runner,expectedDaemonId,left);return result;
}
