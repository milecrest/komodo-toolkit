import { parseStrictJson } from './json.js';
import { parseLiteralEnv, patchLiteralEnv, projectJson, projectJsonShape, type Json, type Projection, type ProjectionShape } from './config.js';
import { validateConfiguration, validateSchema, dataObject, onlyKeys, type ConfigSchema, type CustomValidators } from './schema.js';
import { renderActions, renderVariable, tomlString, type ActionDefinition } from './resources.js';
/** Relative portable path, no traversal or alternate filesystem syntaxes. */
export function relativePath(path:unknown): asserts path is string {
  if(typeof path!=='string'||!path||path.split('/').some(s=>!s||s==='.'||s==='..'||!(/^[A-Za-z0-9_.-]+$/).test(s)||s.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) throw new Error('Unsafe relative path');
}
export type IntegrationManifest={version:1; application:string; configuration:{path:string;format:'env'|'json'|'yaml'|'toml';schema:ConfigSchema}; form?:{schemaOutput:string}; variable?:{name:string;description?:string;resourceOutput?:string}&({fields:Projection;shape?:never}|{shape:Readonly<Record<string,ProjectionShape>>;fields?:never}); actions?:{output:string;entries:readonly (Omit<ActionDefinition,'source'>&{entry:string})[]}; nativeFiles?:readonly string[]; resourceTemplates?:readonly {entry:string;output:string}[]};
export type IntegrationResult={configuration:Record<string,Json>; variable?:{name:string;value:string}; files:Readonly<Record<string,string>>};
/** Explicit caller-owned data parser for optional YAML/TOML inputs and native output checks. */
export type IntegrationOptions={validators?:CustomValidators;parseStructured?:(format:'yaml'|'toml',text:string)=>Promise<unknown>;validateResource?:(path:string,contents:string)=>Promise<void>};
// Manifest array declarations must be inert data, just like object declarations.
function dataArray(value:unknown):void {
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||Reflect.ownKeys(value).length!==value.length+1)throw new Error('Expected plain manifest array');
  for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d?.enumerable||!('value' in d))throw new Error('Unsafe manifest array property');}
}
/** Caller supplies repository-relative contents from a trusted snapshot and optional pinned bundle step. No reads/writes itself. */
export async function generateIntegration(manifest:IntegrationManifest, read:(path:string)=>Promise<string>, bundle?:(entry:string,source:string)=>Promise<string>,options:IntegrationOptions={}):Promise<IntegrationResult>{
  const m=dataObject(manifest);onlyKeys(m,['version','application','configuration','form','variable','actions','nativeFiles','resourceTemplates']);
  if(m.version!==1||typeof m.application!=='string'||! /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(m.application)) throw new Error('Invalid manifest');
  const c=manifest.configuration;onlyKeys(dataObject(c),['path','format','schema']);relativePath(c.path);validateSchema(c.schema,options.validators);
  if(!['env','json','yaml','toml'].includes(c.format)) throw new Error('Unsupported configuration format');
  if((c.format==='yaml'||c.format==='toml')&&!options.parseStructured)throw new Error('Structured configuration requires an explicit parser');
  const inputs=new Set<string>(); const outputs=new Set<string>();
  function addInput(p:unknown){relativePath(p);inputs.add(p.toLowerCase());}
  function addOutput(p:unknown){relativePath(p);const k=p.toLowerCase();if(outputs.has(k))throw new Error('Duplicate output');outputs.add(k);}
  addInput(c.path);
  if(manifest.nativeFiles!==undefined){dataArray(manifest.nativeFiles);for(const p of manifest.nativeFiles)addInput(p);}
  if(manifest.form!==undefined){onlyKeys(dataObject(manifest.form),['schemaOutput']);addOutput(manifest.form.schemaOutput);}
  if(manifest.variable!==undefined){const v=manifest.variable;onlyKeys(dataObject(v),['name','description','fields','shape','resourceOutput']);if(typeof v.name!=='string'||! /^[A-Za-z_][A-Za-z0-9_]{0,499}$/.test(v.name))throw new Error('Invalid variable name');if(v.description!==undefined&&(typeof v.description!=='string'||!v.description.trim()||v.description.trim()!==v.description||/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(v.description)))throw new Error('Invalid variable ownership description');if((v.fields===undefined)===(v.shape===undefined))throw new Error('Declare exactly one variable projection');if(v.fields!==undefined){dataObject(v.fields);for(const k of Object.values(v.fields))if(typeof k!=='string'||!c.schema.fields.some(f=>f.key===k))throw new Error('Unknown projection source');}else{dataObject(v.shape);}if(v.resourceOutput!==undefined)addOutput(v.resourceOutput);}
  if(manifest.actions!==undefined){const a=manifest.actions;onlyKeys(dataObject(a),['output','entries']);addOutput(a.output);dataArray(a.entries);if(!a.entries.length||!bundle)throw new Error('Actions require a caller-supplied pinned bundler');for(const e of a.entries){onlyKeys(dataObject(e),['name','entry','description','tags','arguments']);addInput(e.entry);if(e.tags!==undefined)dataArray(e.tags);}}
  if(manifest.resourceTemplates!==undefined){dataArray(manifest.resourceTemplates);for(const t of manifest.resourceTemplates){onlyKeys(dataObject(t),['entry','output']);addInput(t.entry);addOutput(t.output);}}
  for(const output of outputs)for(const other of [...inputs,...outputs])if((inputs.has(other)&&output===other)||output.startsWith(other+'/')||other.startsWith(output+'/'))throw new Error('Input/output path collision');
  // Serialize and validate the requested form schema before invoking caller callbacks.
  // Native resource validators are not applied to the non-native schema JSON.
  const formBinding=manifest.form?JSON.stringify(c.schema,null,2)+'\n':undefined;
  if(formBinding!==undefined)validateSchema(parseStrictJson(formBinding) as unknown as ConfigSchema,options.validators);
  const text=await read(c.path);const input=c.format==='env'?parseLiteralEnv(text):c.format==='json'?parseStrictJson(text):await options.parseStructured!(c.format,text);
  const configuration=validateConfiguration(c.schema,input,options.validators);
  const files:Record<string,string>=Object.create(null);const result:IntegrationResult={configuration,files};
  if(manifest.variable!==undefined){const v=manifest.variable;const value=JSON.stringify(v.fields!==undefined?projectJson(configuration,v.fields):projectJsonShape(configuration,v.shape));if(Array.from(value).length>10000)throw new Error('Variable value exceeds native limit');result.variable={name:v.name,value};if(v.resourceOutput)files[v.resourceOutput]=renderVariable(v.name,value,v.description);}
  if(manifest.actions!==undefined){const defs:ActionDefinition[]=[];for(const e of manifest.actions.entries){const {entry,...def}=e;defs.push({...def,source:await bundle!(entry,await read(entry))});}files[manifest.actions.output]=renderActions(defs);}
  for(const t of manifest.resourceTemplates??[]){
    const template=await read(t.entry);
    // A token must be a complete TOML scalar, never a fragment or embedded string.
    const tokens=/^([ \t]*[A-Za-z0-9_.-]+[ \t]*=[ \t]*)\{\{config:([A-Za-z0-9_.-]+)\}\}([ \t]*\r?)$/gm;
    const replacements=new Map<string,Json>();let index=0;
    const marked=template.replace(tokens,(_all,prefix:string,key:string,suffix:string)=>{
      if(!Object.hasOwn(configuration,key))throw new Error('Missing template field');const val=configuration[key]!;
      if(typeof val!=='string'&&typeof val!=='number'&&typeof val!=='boolean')throw new Error('Expected template scalar');
      let marker:string;do{marker=`__toolkit_scalar_${index++}__`;}while(template.includes(marker));
      replacements.set(marker,val);return prefix+tomlString(marker)+suffix;
    });
    if(marked.includes('{{config:'))throw new Error('Unresolved or misplaced template token');
    let i=0;const values=[...replacements.values()];
    const rendered=template.replace(tokens,(_all,prefix:string,_key:string,suffix:string)=>{
      const val=values[i++]!;return prefix+(typeof val==='string'?tomlString(val):typeof val==='number'&&Object.is(val,-0)?'-0.0':typeof val==='number'&&Number.isInteger(val)&&!Number.isSafeInteger(val)?val.toExponential():String(val))+suffix;
    });
    // The line syntax alone cannot distinguish a TOML assignment from text inside a multiline
    // string. Use the caller's established TOML parser to prove the entire structure is unchanged
    // except for the declared scalar replacements. Simple templates need no extra dependency.
    if(replacements.size&&(/"""|'''/.test(template))){
      if(!options.parseStructured)throw new Error('Multiline resource templates require an explicit TOML parser');
      const expected=await options.parseStructured('toml',marked);
      const seen=new Set<string>();
      function substitute(node:unknown):unknown{
        if(typeof node==='string'&&replacements.has(node)){if(seen.has(node))throw new Error('Ambiguous template token');seen.add(node);return replacements.get(node);}
        if(Array.isArray(node))return node.map(substitute);
        if(node!==null&&typeof node==='object')return Object.fromEntries(Object.entries(dataObject(node)).map(([key,value])=>[key,substitute(value)]));
        return node;
      }
      const wanted=substitute(expected);
      if(seen.size!==replacements.size||JSON.stringify(await options.parseStructured('toml',rendered))!==JSON.stringify(wanted))throw new Error('Template tokens must be standalone TOML scalars');
    }
    files[t.output]=rendered;
  }
  // Native definitions are referenced, not rewritten or duplicated.
  for(const p of manifest.nativeFiles??[]) {
    const contents=await read(p);
    // Native files may be Compose, scripts, or resource definitions. The caller selects the appropriate validator.
    if(options.validateResource)await options.validateResource(p,contents);
  }
  if(options.validateResource)for(const [p,contents] of Object.entries(files))await options.validateResource(p,contents);
  // An optional data-only form binding: the existing versioned schema, not another settings file.
  if(manifest.form&&formBinding!==undefined)files[manifest.form.schemaOutput]=formBinding;
  return result;
}

/** Return the proposed authoritative file contents; writing and Git approval remain caller-owned. */
export function formatConfigurationFile(format:'env'|'json',schema:ConfigSchema,existing:string,proposed:unknown,validators?:CustomValidators):string{
  const values=validateConfiguration(schema,proposed,validators);
  if(format==='json'){onlyKeys(dataObject(parseStrictJson(existing)),schema.fields.map(f=>f.key));return JSON.stringify(values,null,2)+'\n';}
  if(format!=='env')throw new Error('Unsupported configuration format');
  const before=parseLiteralEnv(existing);onlyKeys(before,schema.fields.map(f=>f.key));
  const patch:Record<string,string|null>=Object.create(null);
  for(const f of schema.fields){const v=values[f.key];patch[f.key]=v===undefined?null:String(v);}
  return patchLiteralEnv(existing,patch);
}

/** Produce a manifest plus exactly its requested integration outputs; no writes, no new configuration source. */
export async function scaffoldIntegration(manifest:IntegrationManifest,read:(path:string)=>Promise<string>,options:IntegrationOptions&{manifestOutput?:string;bundle?:(entry:string,source:string)=>Promise<string>}={}):Promise<IntegrationResult>{
  const path=options.manifestOutput??'komodo/manifest.json';relativePath(path);
  const result=await generateIntegration(manifest,read,options.bundle,options);
  const occupied=[manifest.configuration.path,...(manifest.nativeFiles??[]),...(manifest.actions?.entries.map(e=>e.entry)??[]),...(manifest.resourceTemplates?.map(t=>t.entry)??[]),...Object.keys(result.files)].map(p=>p.toLowerCase());
  const key=path.toLowerCase();if(occupied.some(p=>p===key||p.startsWith(key+'/')||key.startsWith(p+'/')))throw new Error('Manifest output collision');
  return {...result,files:{...result.files,[path]:JSON.stringify(manifest,null,2)+'\n'}};
}
