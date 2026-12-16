// Synthetic native Action: uses the caller's Komodo client injected by the native runtime.
// No deployment, filesystem mutation, network operation or secret access.
import { readJsonVariable } from '../../packages/core/dist/komodo.js';
import { collectConfiguration, validateConfiguration } from '../../packages/core/dist/schema.js';
import { sha256HexUtf8, redactDiagnostic } from '../../packages/core/dist/action.js';
const schema={version:1,fields:[{key:'port',type:'integer',required:true,min:1,max:65535},{key:'server',type:'string',required:true,validators:['hostname']}]};
const settings=await readJsonVariable(komodo,'TOOLKIT_NATIVE_FIXTURE_SETTINGS',5000,v=>validateConfiguration(schema,v));
if(settings?.port!==8080)throw new Error('Unexpected fixture settings');
const proposed=await collectConfiguration(schema,settings,{async prompt(){return {kind:'default'};},async confirm(){return true;}},{timeoutMs:5000,confirm:true});
if(proposed?.port!==settings.port||proposed.server!==settings.server||Object.keys(proposed).length!==2)throw new Error('Unexpected form result');
if(await sha256HexUtf8('abc')!=='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')throw new Error('Unexpected hash');
const diagnostic=redactDiagnostic('PASSWORD=synthetic-action-fixture');
if(diagnostic.includes('synthetic-action-fixture'))throw new Error('Diagnostic sanitization failed');
console.log('TOOLKIT_NATIVE_ACTION_OK');
