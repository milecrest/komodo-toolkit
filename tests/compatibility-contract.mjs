// Stable representative Draft 4 consumer contract; copied into two independently installed consumers.
import assert from 'node:assert/strict';
import { generateIntegration, collectConfiguration, validateConfiguration, projectJsonShape, renderActions, parseLiteralEnv } from '@komodo-toolkit/core';
import { mockPrompts } from '@komodo-toolkit/testkit';
export async function check(){
 const schema={version:1,fields:[{key:'NAME',type:'string',required:true},{key:'PORT',type:'integer',default:8080}]};
 const manifest={version:1,application:'historical-fixture',configuration:{path:'settings.env',format:'env',schema},variable:{name:'FIXTURE_SETTINGS',shape:{network:{port:'PORT'}},resourceOutput:'komodo/variables.toml'},resourceTemplates:[{entry:'stack.toml',output:'komodo/stack.toml'}]};
 const data='NAME=fixture\nPORT=8080\n';
 const result=await generateIntegration(manifest,async p=>p==='settings.env'?data:'[[stack]]\nname = {{config:NAME}}\n');
 const io=mockPrompts([{key:'NAME',reply:{kind:'default'}},{key:'PORT',reply:{kind:'default'}}]);
 const form=await collectConfiguration(schema,parseLiteralEnv(data),io,{timeoutMs:1000});io.assertDone();
 assert.deepEqual(form,validateConfiguration(schema,parseLiteralEnv(data)));
 assert.equal(result.variable.value,'{"network":{"port":8080}}');
 assert.equal(result.files['komodo/variables.toml'],'[[variable]]\nname = "FIXTURE_SETTINGS"\nvalue = "{\\"network\\":{\\"port\\":8080}}"\nis_secret = false\n');
 return {generated:result,form,projected:projectJsonShape({PORT:8080},{port:'PORT'}),action:renderActions([{name:'fixture',source:'console.log("ok");'}])};
}
