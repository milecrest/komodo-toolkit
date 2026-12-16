import { dataObject } from './schema.js';
// Native definitions must be inert, dense data, including when used outside the manifest.
function dataArray(value:unknown):void {
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||Reflect.ownKeys(value).length!==value.length+1)throw new Error('Expected plain resource array');
  for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d?.enumerable||!('value' in d))throw new Error('Unsafe resource array property');}
}
/** TOML basic strings, preserving newlines and quotes in Action source. */
export function tomlString(value:string):string {
  if(typeof value!=='string'||/[\uD800-\uDFFF]/u.test(value)) throw new Error('Invalid TOML string');
  return JSON.stringify(value).replace(/\x7f/g,'\\u007f');
}
// Construct TOML array headers at runtime. Literal double-bracket tokens in bundled
// Action source can be interpreted by Core's pre-execution variable/secret interpolation.
function arrayHeader(type:string):string{return String.fromCharCode(91,91)+type+String.fromCharCode(93,93);}
export type ActionDefinition={name:string; source:string; description?:string; tags?:readonly string[]; arguments?:string};
/** Takes already bundled code. Bundling and checking runtime compatibility are caller build steps. */
export function renderActions(actions:readonly ActionDefinition[]):string {
  dataArray(actions);
  const seen=new Set<string>();
  return actions.map(a=>{
    dataObject(a); if(!validNativeName('action',a.name)||seen.has(a.name)||typeof a.source!=='string'||!a.source.trim()) throw new Error('Invalid or duplicate Action');
    if(a.tags!==undefined)dataArray(a.tags);
    if(a.tags!==undefined&&(!Array.isArray(a.tags)||a.tags.some(t=>typeof t!=='string'||!t.trim()||/[\x00-\x1f\x7f]/.test(t))||new Set(a.tags).size!==a.tags.length))throw new Error('Invalid Action tags');
    seen.add(a.name);
    return [arrayHeader('action'),`name = ${tomlString(a.name)}`,`description = ${tomlString(a.description??'')}`,`tags = [${(a.tags??[]).map(tomlString).join(', ')}]`,'[action.config]','run_at_startup = false','schedule_enabled = false','webhook_enabled = false','arguments_format = "toml"',`arguments = ${tomlString(a.arguments??'')}`,`file_contents = ${tomlString(a.source)}`,''].join('\n');
  }).join('\n');
}
export function renderVariable(name:string,value:string,description?:string):string {
  if(typeof name!=='string'||! /^[A-Za-z_][A-Za-z0-9_]{0,499}$/.test(name)) throw new Error('Invalid variable name');
  if(typeof value!=='string'||Array.from(value).length>10000)throw new Error('Invalid variable value');
  if(description!==undefined&&(typeof description!=='string'||!description.trim()||description.trim()!==description||/[\x00-\x1f\x7f]/.test(description)))throw new Error('Invalid variable ownership description');
  return `${arrayHeader('variable')}\nname = ${tomlString(name)}\nvalue = ${tomlString(value)}\nis_secret = false\n${description===undefined?'':`description = ${tomlString(description)}\n`}`;
}

// Komodo accepts both singular and plural TOML keys. Canonicalize only documented native types.
const nativeTypes:Readonly<Record<string,string>>=Object.freeze({server:'servers',swarm:'swarms',builder:'builders',build:'builds',deployment:'deployments',stack:'stacks',repo:'repos',procedure:'procedures',action:'actions',alerter:'alerters',resource_sync:'resource_syncs',user_group:'user_groups',variable:'variables'});
function canonicalType(type:string):string {
  return Object.keys(nativeTypes).find(key=>nativeTypes[key]===type)??type;
}
// Core normalizes names on create/update. Exact references must use the already
// canonical identity; otherwise distinct declarations can resolve to one name.
export function validNativeName(type:string,name:unknown):name is string {
  if(typeof name!=='string'||!name.trim()||/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(name))return false;
  if(type==='variable')return /^[A-Za-z_][A-Za-z0-9_]{0,499}$/.test(name);
  // Core parses ObjectId-looking resource references as IDs, not names.
  // Variable and user-group identities are separate from this resource lookup contract.
  if(Object.hasOwn(nativeTypes,type)&&type!=='user_group'&&/^[0-9a-fA-F]{24}$/.test(name))return false;
  if(type==='stack'||type==='build')return /^[a-z0-9][a-z0-9_-]*$/.test(name);
  if(type==='deployment')return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
  if(type==='repo'&&name.includes(' '))return false;
  // User groups are separate entities, not normalized by resource::validated_name.
  return !Object.hasOwn(nativeTypes,type)||type==='user_group'||name===name.trim();
}
function resourceEntries(doc:Record<string,unknown>,type:string):unknown[]|undefined {
  const plural=Object.hasOwn(nativeTypes,type)?nativeTypes[type]:undefined;
  if(plural&&Object.hasOwn(doc,type)&&Object.hasOwn(doc,plural))throw new Error('Duplicate native resource collection');
  const key=Object.hasOwn(doc,type)?type:plural&&Object.hasOwn(doc,plural)?plural:undefined;
  if(key===undefined)return undefined;
  const entries=doc[key];dataArray(entries);return entries as unknown[];
}
function selectedTypes(types:readonly string[]):string[]{
  dataArray(types);
  if(types.some(t=>typeof t!=='string'||! /^[a-z][a-z0-9_]*$/.test(t)))throw new Error('Invalid resource type selection');
  const selected=types.map(canonicalType);if(new Set(selected).size!==selected.length)throw new Error('Invalid resource type selection');return selected;
}
/** Validate caller-selected native resource collections after parsing with a native TOML parser.
 * Not a replacement for the version-specific Komodo resource schema. External references are explicit.
 */
export function validateResourceReferences(document:unknown,types:readonly string[],references:readonly {type:string;name:string}[]=[],external:readonly {type:string;name:string}[]=[]):void{
  const doc=dataObject(document);const names=new Set<string>();const selected=selectedTypes(types);const typeSet=new Set(selected);
  dataArray(references);dataArray(external);
  const key=(type:string,name:string)=>{if(typeof type!=='string'||!typeSet.has(canonicalType(type))||!validNativeName(canonicalType(type),name))throw new Error('Invalid resource reference');return `${canonicalType(type)}\0${name}`;};
  for(const type of selected){const entries=resourceEntries(doc,type);if(entries===undefined)continue;for(const entry of entries){const item=dataObject(entry);const k=key(type,item.name as string);if(names.has(k))throw new Error('Duplicate resource identity');names.add(k);if(item.config!==undefined)dataObject(item.config);if(item.tags!==undefined){dataArray(item.tags);if(!Array.isArray(item.tags)||item.tags.some(t=>typeof t!=='string'||!t.trim()||/[\x00-\x1f\x7f]/.test(t))||new Set(item.tags).size!==item.tags.length)throw new Error('Invalid resource tags');}}}
  for(const r of external){dataObject(r);names.add(key(r.type,r.name));}
  for(const r of references){dataObject(r);if(!names.has(key(r.type,r.name)))throw new Error('Unresolved resource reference');}
}

/** Parse a caller-selected set of native TOML files and validate resource identity/references across files.
 * The caller provides a pinned TOML parser and, where available, the native version-specific validator.
 * No native resources are created, updated, or listed by this function.
 */
export async function validateResourceFiles(files:Readonly<Record<string,string>>,types:readonly string[],parse:(text:string)=>Promise<unknown>,options:{references?:readonly {type:string;name:string}[];external?:readonly {type:string;name:string}[];validateNative?:(path:string,document:unknown)=>Promise<void>}={}):Promise<void>{
  dataObject(files);const selected=selectedTypes(types);
  const combined:Record<string,unknown[]>=Object.create(null);
  for(const [path,text] of Object.entries(files)){
    if(typeof text!=='string')throw new Error('Invalid resource file');
    const document=dataObject(await parse(text));
    if(options.validateNative)await options.validateNative(path,document);
    for(const type of selected){
      const entries=resourceEntries(document,type);if(entries===undefined)continue;
      for(const entry of entries)(combined[type]??=[]).push(entry);
    }
  }
  validateResourceReferences(combined,selected,options.references,options.external);
}
