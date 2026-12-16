// Repository-local verification only. Requires caller-provided immutable build tools.
// No downloads, publication, live Komodo writes, or distributed command interface.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, readdir, rm, lstat, realpath } from 'node:fs/promises';
import { resolve, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { bundleAction, generateIntegration, validateResourceFiles, parseStructuredConfig } from '../../packages/core/dist/index.js';
import { localCommandRunner } from '../../packages/core/dist/local-command.js';
const required=['TOOLKIT_ESBUILD_MODULE','TOOLKIT_ESBUILD_VERSION','TOOLKIT_DENO','TOOLKIT_DENO_VERSION'];
for(const key of required)if(!process.env[key])throw new Error(`Missing required verification input: ${key}`);
for(const key of ['TOOLKIT_ESBUILD_MODULE','TOOLKIT_DENO'])if(!isAbsolute(process.env[key]))throw new Error(`${key} must be an absolute trusted path`);
const mod=await import(pathToFileURL(process.env.TOOLKIT_ESBUILD_MODULE).href);
const esbuild=mod.default??mod;
assert.equal(esbuild.version,process.env.TOOLKIT_ESBUILD_VERSION,'Bundler version mismatch');
assert.equal(typeof esbuild.build,'function');
const deno=process.env.TOOLKIT_DENO;
const version=execFileSync(deno,['--version'],{encoding:'utf8',timeout:10000}).split('\n')[0];
assert.equal(version?.split(' ')[1],process.env.TOOLKIT_DENO_VERSION,'Deno version mismatch');
const manifest=JSON.parse(await readFile('tests/native/manifest.json','utf8'));
const read=path=>readFile(path,'utf8');
const bundle=entry=>bundleAction(entry,esbuild.build);
const result=await generateIntegration(manifest,read,bundle);
assert.deepEqual(await generateIntegration(manifest,read,bundle),result,'Generation/bundling must be deterministic');
assert.equal(result.variable.value,'{"port":8080,"server":"toolkit-native-fixture-server"}');
const files=Object.fromEntries(Object.entries(result.files).filter(([path])=>path.endsWith('.toml')));
files['procedure.toml']=await readFile('tests/native/procedure.toml','utf8');
const run=localCommandRunner({maxOutputBytes:2_000_000});
const parse=text=>parseStructuredConfig('toml',text,run,10000);
await validateResourceFiles(files,['action','variable','procedure'],parse,{references:[{type:'action',name:'toolkit-native-fixture-action'},{type:'variable',name:result.variable.name}]});
const action=(await parse(files['actions.toml'])).action.find(a=>a.name==='toolkit-native-fixture-action');
assert.ok(action);
// The fixture intentionally contains no native substitutions. The exact bundle
// must not accidentally contain a double-opening-bracket interpolation token.
// This is a conservative static gate, not execution of Core's Rust interpolator.
for(const a of (await parse(files['actions.toml'])).action)assert.ok(!a.config.file_contents.includes('['+'['),'Unexpected native interpolation delimiter in synthetic Action bundle');
const work=await mkdtemp(join(tmpdir(),'toolkit-native-bundle-'));
try{
 const script=join(work,'standalone.mjs');
 // Only synthetic client setup; no network permission, real Deno executes the exact bundled code.
 const prelude=`const komodo={async read(type,params){if(type!=="GetVariable"||params.name!=="TOOLKIT_NATIVE_FIXTURE_SETTINGS")throw new Error("Unexpected native call");return {name:params.name,value:${JSON.stringify(result.variable.value)},is_secret:false};}};\n`;
 // Native runtime also supplies 'komodo'; this prelude models only the read-only synthetic API.
 await writeFile(script,prelude+'\nasync function main(){\n'+action.config.file_contents+'\n}\nawait main();\n',{mode:0o600});
 const output=execFileSync(deno,['run','--no-config','--no-lock','--cached-only',script],{encoding:'utf8',timeout:20000,maxBuffer:1_000_000});
 assert.equal(output.trim(),'TOOLKIT_NATIVE_ACTION_OK');
 const out=process.env.TOOLKIT_NATIVE_OUTPUT_DIR;
 if(out){const dir=resolve(out);if(!isAbsolute(out)||await realpath(dir)!==dir||!(await lstat(dir)).isDirectory()||(await readdir(dir)).length)throw new Error('Explicit native fixture output directory must be an existing empty canonical directory');
  for(const [name,text] of Object.entries({...files,'form-schema.json':result.files['form-schema.json']}))await writeFile(join(dir,name),text,{flag:'wx',mode:0o600});
 }
 console.log('Native Action bundle and Deno execution verified (synthetic API only).');
}finally{await rm(work,{recursive:true,force:true});}
