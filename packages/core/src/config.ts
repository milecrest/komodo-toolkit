export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const blocked = new Set(['__proto__','constructor','prototype']);
function safeKey(key: string): void { if (!key || blocked.has(key)) throw new Error('Unsafe configuration key'); }
/** Literal env dialect: KEY=value, blank lines, whole-line comments. No expansion or inline comments. */
export function parseLiteralEnv(raw: string): Record<string,string> {
  const out: Record<string,string> = Object.create(null);
  for (const [i,line] of raw.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const eq = line.indexOf('=');
    const key = line.slice(0,eq);
    if (eq < 1 || !KEY.test(key) || /[\x00-\x1f\x7f]/.test(line)) throw new Error(`Invalid literal env assignment on line ${i+1}`);
    safeKey(key);
    if (Object.hasOwn(out,key)) throw new Error(`Duplicate env assignment on line ${i+1}`);
    out[key] = line.slice(eq+1);
  }
  return out;
}
export function patchLiteralEnv(raw: string, patch: Readonly<Record<string,string|null>>): string {
  parseLiteralEnv(raw);
  const remaining = new Map(Object.entries(patch));
  for (const [key,value] of remaining) {
    safeKey(key);
    if (!KEY.test(key) || (value !== null && (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)))) throw new Error('Invalid literal env patch');
  }
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw ? raw.split(/\r?\n/) : [];
  if (lines.at(-1) === '') lines.pop();
  const out: string[] = [];
  for (const line of lines) {
    const key = line.slice(0,line.indexOf('='));
    if (remaining.has(key)) {
      const value = remaining.get(key);
      if (value !== null) out.push(`${key}=${value}`);
      remaining.delete(key);
    } else out.push(line);
  }
  for (const [key,value] of remaining) if (value !== null) out.push(`${key}=${value}`);
  return out.length ? out.join(eol)+eol : '';
}
export type Projection = Readonly<Record<string,string>>;
/** Draft scalar projection. Caller explicitly declares output keys and non-secret scalar source keys. */
export function projectJson(source: Readonly<Record<string,unknown>>, fields: Projection, sensitiveKeys: readonly string[] = []): Record<string,Json> {
  const out: Record<string,Json> = Object.create(null);
  if (!fields || typeof fields !== 'object' || ![null,Object.prototype].includes(Object.getPrototypeOf(fields))) throw new Error('Invalid projection fields');
  for (const target of Reflect.ownKeys(fields)) {
    if (typeof target !== 'string') throw new Error('Invalid projection key');
    const mapping = Object.getOwnPropertyDescriptor(fields,target);
    if (!mapping?.enumerable || !('value' in mapping) || typeof mapping.value !== 'string') throw new Error('Invalid projection field');
    const key = mapping.value;
    safeKey(target); safeKey(key);
    if (sensitiveKeys.includes(key)) throw new Error('Sensitive field cannot be projected');
    const descriptor = Object.getOwnPropertyDescriptor(source,key);
    if (!descriptor || !('value' in descriptor)) throw new Error('Missing or non-data projection field');
    const value: unknown = descriptor.value;
    if (!(value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))) throw new Error('Expected JSON scalar projection value');
    out[target] = value as Json;
  }
  return out;
}

/** Explicit nested projection: each string leaf names a scalar source field. No implicit object copying. */
export type ProjectionShape = string | readonly ProjectionShape[] | {readonly [key:string]:ProjectionShape};
export function projectJsonShape(source:Readonly<Record<string,unknown>>,shape:Readonly<Record<string,ProjectionShape>>,sensitiveKeys:readonly string[]=[]):Record<string,Json>{
  const visiting=new Set<object>();
  function walk(node:ProjectionShape,depth:number):Json{
    if(depth>64)throw new Error('Projection nesting limit exceeded');
    if(typeof node==='string')return projectJson(source,{value:node},sensitiveKeys).value!;
    if(!node||typeof node!=='object'||visiting.has(node))throw new Error('Invalid projection shape');
    visiting.add(node);
    try{
      if(Array.isArray(node)){
        const out:Json[]=[];
        for(let i=0;i<node.length;i++){const d=Object.getOwnPropertyDescriptor(node,String(i));if(!d||!('value' in d))throw new Error('Invalid array projection');out.push(walk(d.value,depth+1));}
        if(Reflect.ownKeys(node).length!==node.length+1)throw new Error('Unexpected array projection property');return out;
      }
      if(![null,Object.prototype].includes(Object.getPrototypeOf(node)))throw new Error('Invalid projection object');
      const out:Record<string,Json>=Object.create(null);
      for(const key of Reflect.ownKeys(node)){
        if(typeof key!=='string')throw new Error('Invalid projection key');safeKey(key);const d=Object.getOwnPropertyDescriptor(node,key);if(!d?.enumerable||!('value' in d))throw new Error('Invalid projection property');out[key]=walk(d.value,depth+1);
      }
      return out;
    }finally{visiting.delete(node);}
  }
  if(!shape||typeof shape!=='object'||Array.isArray(shape))throw new Error('Projection root must be an object');
  return walk(shape,0) as Record<string,Json>;
}
