// Portable address parsing uses the standard URL parser for IPv6 syntax/normalization.
// No host executable, network access, DNS lookup or platform-specific runtime dependency.
export function ipBits(value:string):{family:4|6;bits:bigint;width:number}{
  if(typeof value!=='string'||!value||value.length>80)throw new Error('Invalid IP address');
  if(!value.includes(':')){const p=value.split('.');if(p.length!==4||p.some(x=>! /^(?:0|[1-9][0-9]{0,2})$/.test(x)||Number(x)>255))throw new Error('Invalid IPv4 address');return {family:4,bits:p.reduce((a,x)=>(a<<8n)|BigInt(x),0n),width:32};}
  if(!/^[0-9A-Fa-f:.]+$/.test(value))throw new Error('Invalid IPv6 address');let normalized:string;try{normalized=new URL('http://['+value+']/').hostname.slice(1,-1);}catch{throw new Error('Invalid IPv6 address');}
  const sides=normalized.split('::');if(sides.length>2)throw new Error('Invalid IPv6 address');const a=sides[0]?sides[0].split(':'):[];const b=sides[1]?sides[1].split(':'):[];const parts=sides.length===2?[...a,...Array<string>(8-a.length-b.length).fill('0'),...b]:a;
  if(parts.length!==8||parts.some(p=>! /^[a-f0-9]{1,4}$/.test(p)))throw new Error('Invalid IPv6 address');return {family:6,bits:parts.reduce((v,p)=>(v<<16n)|BigInt('0x'+p),0n),width:128};
}
export function cidrBits(value:string){if(typeof value!=='string')throw new Error('Invalid CIDR');const parts=value.split('/');if(parts.length!==2||! /^(?:0|[1-9][0-9]{0,2})$/.test(parts[1]!))throw new Error('Invalid CIDR');const ip=ipBits(parts[0]!);const prefix=Number(parts[1]);if(prefix>ip.width)throw new Error('Invalid CIDR prefix');const shift=BigInt(ip.width-prefix);if((ip.bits>>shift)<<shift!==ip.bits)throw new Error('CIDR host bits must be zero');return {...ip,prefix};}
export function overlaps(a:ReturnType<typeof cidrBits>,b:ReturnType<typeof cidrBits>):boolean{if(a.family!==b.family)return false;const shift=BigInt(a.width-Math.min(a.prefix,b.prefix));return a.bits>>shift===b.bits>>shift;}
