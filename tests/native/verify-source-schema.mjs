// Static verification against the actual schema in a trusted upstream checkout.
// Source-passthrough is intentional: the schema checks resource shapes, not Action execution.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm,realpath} from 'node:fs/promises';
import {join,isAbsolute,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {generateIntegration} from '../../packages/core/dist/index.js';
const source=process.env.TOOLKIT_NATIVE_SOURCE;
assert.ok(source&&isAbsolute(source)&&await realpath(source)===source);
assert.match(process.env.TOOLKIT_RESOURCE_SCHEMA_SHA256??'',/^[a-f0-9]{64}$/);
assert.ok(process.env.TOOLKIT_JSONSCHEMA_VERSION);
const schema=join(source,'ui/public/schema/resources.json');
const work=await mkdtemp(join(tmpdir(),'toolkit-source-schema-'));
try{
 const read=path=>readFile(path,'utf8');
 const native=await generateIntegration(JSON.parse(await read('tests/native/manifest.json')),read,read);
 const minimal=await generateIntegration(JSON.parse(await read('examples/minimal/manifest.json')),p=>read(join('examples/minimal',p)));
 const files=[];
 for(const [prefix,result] of [['native',native],['minimal',minimal]])for(const [path,text] of Object.entries(result.files))if(path.endsWith('.toml')){const dest=join(work,prefix+'-'+path.replaceAll('/','-'));await writeFile(dest,text);files.push(dest);}
 files.push(resolve('tests/native/procedure.toml'));
 const verify=(...paths)=>spawnSync('python3',['tests/native/verify-resource-schema.py',schema,...paths],{encoding:'utf8',timeout:30000});
 const result=verify(...files);assert.equal(result.status,0,result.stdout+result.stderr);console.log(result.stdout.trim());
 const path=join(work,'negative.toml');
 for(const [text,valid] of [['[[variables]]\nname="FIXTURE"\nvalue="{}"\n',true],['[[variables]]\nname="FIXTURE"\nvalue=42\n',false],['[[variable]]\nname="A"\n[[variables]]\nname="B"\n',false],['[[action]]\nname="fixture"\n[action.config]\nfile_contents=42\n',false],['[[actoin]]\nname="fixture"\n',false]]){
  await writeFile(path,text);const result=verify(path);assert.equal(result.status,valid?0:1,result.stdout+result.stderr);
 }
 console.log('Actual source schema rejects wrong native field types, unknown collections and mixed aliases; valid plural alias passed. Action source was not bundled or executed.');
}finally{await rm(work,{recursive:true,force:true});}
