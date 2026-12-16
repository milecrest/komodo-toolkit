import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as core from '../packages/core/dist/index.js';
import {readTrustedArtifact} from '../packages/core/dist/files.js';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
const schema={version:1,fields:[{key:'NAME',type:'string',required:true}]};
const base={version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema}};
const run=localCommandRunner({maxOutputBytes:1_048_576});
const parse=(format,text)=>core.parseStructuredConfig(format,text,run,2000);
test('strict tag resolution handles native names, IDs, ObjectId shapes and ambiguous catalogs',()=>{
 const tags=[{_id:{$oid:'0123456789abcdef01234567'},name:'example'},{id:'id-2',name:'other'}];
 assert.deepEqual(core.resolveTagNames(['example','id-2',{$oid:'0123456789abcdef01234567'},{name:'other',id:'id-2'},{name:'example'}],tags),['example','other','example','other','example']);
 for(const ref of ['unknown','aaaaaaaaaaaaaaaaaaaaaaaa',{name:'example',id:'id-2'},{name:'example',id:'missing'},{id:'id-2',$oid:'wrong'},null])assert.throws(()=>core.resolveTagNames([ref],tags));
 assert.throws(()=>core.resolveTagNames(['example'],[...tags,{id:'id-3',name:'example'}]),/ambiguous/);
 assert.throws(()=>core.resolveTagNames(['example'],[...tags,{id:'example',name:'collision'}]),/Ambiguous/);
 assert.throws(()=>core.resolveTagNames([],null));
});
test('provider selection uses only an exact caller-supplied account without fallback',()=>{
 const one={username:'first',token:'fixture-only'};const two={username:'second'};
 assert.equal(core.selectProviderAccount([one,two],'second'),two);
 assert.throws(()=>core.selectProviderAccount([one,two],'missing'),/Missing/);
 assert.throws(()=>core.selectProviderAccount([one,one],'first'),/ambiguous/);
 assert.throws(()=>core.resolveResource([{name:'first',id:'a'}],{name:'first',id:'a'}),/Exactly one/);
 assert.throws(()=>core.resolveResource([{name:'first',id:'a',_id:{$oid:'b'}}],{name:'first'}),/Conflicting/);
});
test('invalid optional manifest declarations fail before reads or bundling',async()=>{
 for(const key of ['variable','actions','form','nativeFiles','resourceTemplates'])for(const value of [null,false,0,'']){
  await assert.rejects(core.generateIntegration({...base,[key]:value},async()=>assert.fail('unexpected file read'),async()=>assert.fail('unexpected bundle')));
 }
});
test('JSON configuration edit refuses unknown existing fields like the other formats',()=>{
 assert.throws(()=>core.formatConfigurationFile('json',schema,'{"NAME":"before","UNDECLARED":"keep"}',{NAME:'after'}),/Unknown/);
 assert.equal(core.formatConfigurationFile('json',schema,'{"NAME":"before"}',{NAME:'after'}),'{\n  "NAME": "after"\n}\n');
});
test('form confirmation requires boolean true and cancellation remains an error',async()=>{
 const existing={NAME:'ok'},prompt=async()=>({kind:'default'});
 assert.equal(await core.collectConfiguration(schema,existing,{prompt,confirm:async()=> 'yes'},{timeoutMs:1000,confirm:true}),null);
 const ctl=new AbortController();
 await assert.rejects(core.collectConfiguration(schema,existing,{prompt,confirm:async()=>{ctl.abort();return false;}},{timeoutMs:1000,confirm:true,signal:ctl.signal}),/cancelled/i);
});
test('UTF-8 BOM is preserved through raw file and base64 text transports',async()=>{
 const text='\ufeffnon-secret content 🐍';assert.equal(core.decodeBase64Utf8(core.encodeBase64Utf8(text)),text);
 const dir=await mkdtemp(join(tmpdir(),'toolkit-bom-'));
 try{await writeFile(join(dir,'input'),text);assert.equal(await readTrustedArtifact(dir,'input'),text);}finally{await rm(dir,{recursive:true,force:true});}
});
test('native resource validation rejects control characters in tags',()=>{
 assert.throws(()=>core.validateResourceReferences({stack:[{name:'fixture',tags:['bad\nname']}]},['stack']),/Invalid resource tags/);
});
test('multiline native templates require structural TOML validation for scalar substitution',async()=>{
 const manifest={...base,resourceTemplates:[{entry:'resource.toml',output:'komodo/resource.toml'}]};
 const data={NAME:"literal ''' \\\"\n☃"};
 const legitimate="[[stack]]\nname = {{config:NAME}}\n[stack.config]\nscript = '''\nkeep me\n'''\n";
 const read=template=>async p=>p==='settings.json'?JSON.stringify(data):template;
 await assert.rejects(core.generateIntegration(manifest,read(legitimate)),/explicit TOML parser/);
 const result=await core.generateIntegration(manifest,read(legitimate),undefined,{parseStructured:parse});
 assert.deepEqual(await parse('toml',result.files['komodo/resource.toml']),{stack:[{name:data.NAME,config:{script:'keep me\n'}}]});
 const embedded="[[stack]]\nname = 'fixture'\n[stack.config]\nscript = '''\nname = {{config:NAME}}\n'''\n";
 await assert.rejects(core.generateIntegration(manifest,read(embedded),undefined,{parseStructured:parse}),/standalone TOML scalars/);
});

test('cancellation before a queued operation starts prevents the operation from running',async()=>{
 const abort=new AbortController();let called=false;
 const result=core.within(async()=>{called=true;},1000,abort.signal);abort.abort();
 await assert.rejects(result,/cancelled/i);await Promise.resolve();assert.equal(called,false);
});
