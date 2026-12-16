import { within } from './action.js';
import {ipBits,cidrBits} from './network-data.js';
import type { Json } from './config.js';
export type Scalar = string | number | boolean | null;
export type Field = { key: string; label?: string; type: 'string'|'integer'|'number'|'boolean'; required?: boolean; default?: Scalar; choices?: readonly Scalar[]; when?: { key: string; equals: Scalar }; min?: number; max?: number; secretReference?: boolean; placeholders?: readonly string[]; validators?: readonly string[] };
export type ConfigSchema = { version: 1; fields: readonly Field[] };
const safe = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export function assertKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !safe.test(key) || ['constructor','prototype','__proto__'].includes(key)) throw new Error('Invalid field key');
}
export function dataObject(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![null,Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error('Expected plain data object');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || ['constructor','prototype','__proto__'].includes(key) || !Object.getOwnPropertyDescriptor(value,key)?.enumerable || !('value' in Object.getOwnPropertyDescriptor(value,key)!)) throw new Error('Unsafe data property');
  }
  return value as Record<string,unknown>;
}
export function onlyKeys(obj: Record<string,unknown>, keys: readonly string[]): void {
  if (Object.keys(obj).some(k=>!keys.includes(k))) throw new Error('Unknown declaration field');
}
// Reject sparse arrays and non-data properties before any iterator can invoke them.
function dataArray(value: unknown): void {
  if (!Array.isArray(value) || Object.getPrototypeOf(value)!==Array.prototype || Reflect.ownKeys(value).length!==value.length+1) throw new Error('Expected plain data array');
  for(let i=0;i<value.length;i++) {
    const d=Object.getOwnPropertyDescriptor(value,String(i));
    if(!d?.enumerable||!('value' in d))throw new Error('Unsafe array property');
  }
}
export type CustomValidators=Readonly<Record<string,(value:string)=>boolean>>;
function validator(name:string,custom:CustomValidators): (value:string)=>boolean {
  switch(name){
    case 'url':return v=>{const u=new URL(v);return ['http:','https:'].includes(u.protocol)&&!!u.hostname&&!u.username&&!u.password&&!/[\s\x00-\x1f]/.test(v);};
    case 'hostname':return v=>v.length<=253&&v.replace(/\.$/,'').split('.').every(p=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(p));
    case 'ip':return v=>{ipBits(v);return true;};
    case 'cidr':return v=>{cidrBits(v);return true;};
    case 'path':return v=>v.startsWith('/')&&v.split('/').slice(1).every(p=>!!p&&p!=='.'&&p!=='..'&&!/[\x00-\x1f\x7f\\]/.test(p));
    case 'docker-network':return v=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(v);
    default:{const d=Object.getOwnPropertyDescriptor(custom,name);if(!d||!('value' in d)||typeof d.value!=='function')throw new Error('Unknown configuration validator');return d.value as (value:string)=>boolean;}
  }
}
function parseField(f: Field, raw: unknown,custom:CustomValidators): Scalar {
  let val = raw;
  if (typeof val === 'string' && f.type !== 'string') {
    if (f.type === 'boolean') { if (val==='true') val=true; else if (val==='false') val=false; }
    else if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(val)) val=Number(val);
  }
  const ok = f.type==='string' ? typeof val==='string' : f.type==='boolean' ? typeof val==='boolean' : typeof val==='number' && Number.isFinite(val) && (f.type!=='integer'||Number.isSafeInteger(val));
  if (!ok || (f.required && val==='') || (f.secretReference && (typeof val!=='string'||!val.trim()))) throw new Error(`Invalid value for ${f.key}`);
  if (typeof val==='number' && ((f.min!==undefined&&val<f.min)||(f.max!==undefined&&val>f.max))) throw new Error(`Value out of range for ${f.key}`);
  if (typeof val==='string' && f.placeholders?.includes(val)) throw new Error(`Placeholder value for ${f.key}`);
  if (f.choices && !f.choices.some(v=>Object.is(v,val))) throw new Error(`Invalid choice for ${f.key}`);
  if(f.validators){if(/[\uD800-\uDFFF]/u.test(val as string))throw new Error(`Invalid value for ${f.key}`);for(const name of f.validators){let ok=false;try{ok=validator(name,custom)(val as string)===true;}catch{/* No caller callback error or raw value in diagnostics. */}if(!ok)throw new Error(`Invalid value for ${f.key}`);}}
  return val as Scalar;
}
export function validateSchema(schema: ConfigSchema,custom:CustomValidators={}): void {
  const s=dataObject(schema); onlyKeys(s,['version','fields']);
  if(s.version!==1||!Array.isArray(s.fields)) throw new Error('Unsupported configuration schema');
  dataArray(s.fields);
  const seen=new Map<string,Field>();
  for (const f of schema.fields) {
    onlyKeys(dataObject(f),['key','label','type','required','default','choices','when','min','max','secretReference','placeholders','validators']); assertKey(f.key);
    if(seen.has(f.key)||!['string','integer','number','boolean'].includes(f.type)) throw new Error('Invalid or duplicate field');
    if(f.label!==undefined&&(typeof f.label!=='string'||/[\x00-\x1f\x7f]/.test(f.label))) throw new Error('Invalid label');
    for(const b of [f.required,f.secretReference]) if(b!==undefined&&typeof b!=='boolean') throw new Error('Invalid field flag');
    if(f.secretReference&&f.type!=='string') throw new Error('Secret references must be strings');
    if(f.min!==undefined||f.max!==undefined) {
      if(!['integer','number'].includes(f.type)||[f.min,f.max].some(v=>v!==undefined&&!Number.isFinite(v))||(f.min!==undefined&&f.max!==undefined&&f.min>f.max)) throw new Error('Invalid numeric bounds');
    }
    if(f.placeholders!==undefined)dataArray(f.placeholders);
    if(f.placeholders!==undefined&&(f.type!=='string'||!Array.isArray(f.placeholders)||!f.placeholders.length||f.placeholders.some(v=>typeof v!=='string')||new Set(f.placeholders).size!==f.placeholders.length))throw new Error('Invalid placeholders');
    if(f.validators!==undefined){dataArray(f.validators);if(f.type!=='string'||!f.validators.length||new Set(f.validators).size!==f.validators.length||f.validators.some(n=>typeof n!=='string'||! /^[A-Za-z][A-Za-z0-9_.-]*$/.test(n)))throw new Error('Invalid validator declaration');for(const name of f.validators)validator(name,custom);}
    if(f.choices!==undefined) {
      dataArray(f.choices);
      if(!Array.isArray(f.choices)||!f.choices.length) throw new Error('Invalid choices');
      const {choices: _choices,...withoutChoices}=f;
      for(const v of f.choices) if(!Object.is(parseField(withoutChoices,v,custom),v)) throw new Error('Choice must use declared type');
    }
    if(f.default!==undefined) parseField(f,f.default,custom);
    if(f.when!==undefined) { onlyKeys(dataObject(f.when),['key','equals']); const prior=seen.get(f.when.key); if(!prior||!Object.is(parseField(prior,f.when.equals,custom),f.when.equals)) throw new Error('Condition must refer to a preceding compatible field'); }
    seen.set(f.key,f);
  }
}
function active(f: Field,out: Record<string,Json>): boolean {return !f.when||Object.is(out[f.when.key],f.when.equals);}
export function validateConfiguration(schema: ConfigSchema, input: unknown,custom:CustomValidators={}): Record<string,Json> {
  validateSchema(schema,custom); const data=dataObject(input); onlyKeys(data,schema.fields.map(f=>f.key));
  const out: Record<string,Json>=Object.create(null);
  for(const f of schema.fields) {
    if(!active(f,out)) continue;
    const raw=Object.hasOwn(data,f.key)?data[f.key]:f.default;
    if(raw===undefined) {if(f.required) throw new Error(`Missing field ${f.key}`);continue;}
    out[f.key]=parseField(f,raw,custom);
  }
  return out;
}
// Form declarations are data, not live objects owned by the prompt adapter.
// Copy known nested fields without invoking accessors, before custom validation.
function copyFormField(field:Field):Field {
  const copy={...dataObject(field)} as Field;
  for(const key of ['choices','placeholders','validators'] as const){
    if(copy[key]!==undefined){dataArray(copy[key]);Object.assign(copy,{[key]:[...copy[key]!]});}
  }
  if(copy.when!==undefined)copy.when={...dataObject(copy.when)} as NonNullable<Field['when']>;
  return copy;
}
export type Prompt = { field: Field; current?: Scalar; error?: string };
export type PromptReply = { kind:'value'; value: unknown } | { kind:'default'|'skip'|'cancel' };
export interface FormIO { prompt(request: Prompt): Promise<PromptReply>; confirm?(): Promise<boolean>; }
/** Returns proposed settings only; IO must not log raw values. References, never actual secrets. */
export async function collectConfiguration(schema: ConfigSchema, existing: unknown, io: FormIO, options: {timeoutMs:number; signal?:AbortSignal; confirm?:boolean;validators?:CustomValidators}): Promise<Record<string,Json>|null> {
  const {timeoutMs,signal,confirm}=options;
  const supplied=options.validators??{};const custom:Record<string,(value:string)=>boolean>=Object.create(null);
  for(const name of Object.getOwnPropertyNames(supplied)){const d=Object.getOwnPropertyDescriptor(supplied,name);if(d&&'value' in d&&typeof d.value==='function')custom[name]=d.value;}
  const original=dataObject(schema);onlyKeys(original,['version','fields']);dataArray(original.fields);
  schema={version:schema.version,fields:schema.fields.map(copyFormField)};
  const data={...dataObject(existing)};validateSchema(schema,custom);onlyKeys(data,schema.fields.map(f=>f.key));
  const out:Record<string,Json>=Object.create(null);
  const deadline=performance.now()+timeoutMs;
  const check=()=>{if(signal?.aborted||performance.now()>=deadline) throw new Error('Form cancelled or timed out');};
  return within(async()=>{
    for(const f of schema.fields) {
      if(!active(f,out)) continue;
      let current: Scalar|undefined; let error:string|undefined;
      try {const raw=Object.hasOwn(data,f.key)?data[f.key]:f.default; if(raw!==undefined) current=parseField(f,raw,custom);} catch {error='Existing value is invalid';}
      for (;;) {
        check();
        const reply=await io.prompt({field:copyFormField(f),...(current!==undefined?{current}:{}),...(error?{error}:{})});
        check();
        if(reply.kind==='cancel') return null;
        if(reply.kind==='skip'&&!f.required&&f.default===undefined) break;
        try {
          if(reply.kind==='default'&&current!==undefined) out[f.key]=current;
          else if(reply.kind==='value') out[f.key]=parseField(f,reply.value,custom);
          else throw new Error('Invalid response');
          break;
        } catch {error=`Invalid value for ${f.key}`;}
      }
    }
    check();
    if(confirm){
      if(!io.confirm)return null;
      const confirmed=await io.confirm();
      check();
      if(confirmed!==true)return null;
    }
    check();
    return validateConfiguration(schema,out,custom);
  },timeoutMs,signal);
}

/** Render plain terminal questions through a caller-supplied line input transport. No confidential input. */
export function terminalFormIO(ask:(question:string)=>Promise<string|null>):FormIO{
  return {async prompt({field,current,error}){
    const label=field.label??field.key;
    const details=[field.type,field.required?'required':'optional',...(field.secretReference?['reference only; do not enter secret values']:[])];
    const question=[...(error?[error]:[]),`${label} (${details.join(', ')})`,...(field.choices?[`Choices: ${field.choices.map(v=>JSON.stringify(v)).join(', ')}`]:[]),...(current!==undefined?[`Current/default: ${JSON.stringify(current)}`]:[]),'Enter a value, :default, :skip, or :cancel. Prefix a literal colon with another colon.'].join('\n');
    const input=await ask(question);
    if(input===null||input===':cancel')return {kind:'cancel'};
    if(input===':default')return {kind:'default'};
    if(input===':skip')return {kind:'skip'};
    return {kind:'value',value:input.startsWith('::')?input.slice(1):input};
  },async confirm(){return (await ask('Accept proposed configuration? Enter yes to confirm.'))==='yes';}};
}
