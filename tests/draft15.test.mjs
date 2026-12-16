import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {collectTerminalConfiguration} from '../packages/core/dist/index.js';

test('native public form display text cannot collide with the upstream exit protocol',async()=>{
 for(const label of ['__KOMODO_EXIT_CODE:0','__KOMODO_EXIT_CODE','__KOMODO_END_OF_OUTPUT__','__KOMODO_START_OF_OUTPUT__']){
  let deleted=0;
  const client={async execute_server_terminal(p,c){
   const result=spawnSync('sh',['-c',p.command],{input:label+'\n',encoding:'utf8',timeout:2000});
   assert.equal(result.status,0,result.stderr);
   assert.ok(result.stdout.includes(' '+label+' (string, required)'));
   assert.ok(result.stdout.includes('\n> '));
   // Match the upstream client prefix rule and Periphery's exact end marker.
   for(const line of (result.stdout+'__KOMODO_EXIT_CODE:0\n').trimEnd().split('\n')){
    if(line==='__KOMODO_END_OF_OUTPUT__')break;
    if(line.startsWith('__KOMODO_EXIT_CODE')){c.onFinish(line.split(':')[1]);return;}
    c.onLine(line);
   }
  },async write(type){assert.equal(type,'DeleteTerminal');deleted++;return {};}};
  const result=await collectTerminalConfiguration(client,'fixture',{version:1,fields:[{key:'NAME',label,type:'string',required:true}]},{},{timeoutMs:3000,cleanupMs:1000,maxOutputChars:4000,maxInputChars:100,onTerminal(){}});
  assert.deepEqual({...result},{NAME:label});assert.equal(deleted,1);
 }
});
