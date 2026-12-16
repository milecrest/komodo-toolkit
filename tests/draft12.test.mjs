import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../packages/core/dist/index.js';
import {mockKomodo} from '../packages/testkit/dist/index.js';

// A lone UTF-16 surrogate is not a Unicode scalar and cannot be sent as a native Rust string.
// Keep valid supplementary-plane Unicode supported; reject malformed inputs before any API request.
test('native terminal requests reject malformed Unicode before any terminal operation',async()=>{
 const never={async execute_server_terminal(){assert.fail('unexpected native request');},async write(){assert.fail('unexpected cleanup');}};
 const opts={timeoutMs:500,cleanupMs:500,maxOutputChars:200};
 for(const invalid of ['\ud800','\udfff','a\ud800b']){
  await assert.rejects(core.runTerminalCommand(never,invalid,['true'],opts),/Invalid terminal request/);
  await assert.rejects(core.runTerminalCommand(never,'fixture',['printf',invalid],opts),/Invalid terminal request/);
  await assert.rejects(core.collectTerminalConfiguration(never,invalid,{version:1,fields:[]},{},{...opts,maxInputChars:10,onTerminal(){assert.fail('unexpected announcement');}}),/Invalid terminal form options/);
 }
 let count=0;
 const valid={async execute_server_terminal(p,c){assert.match(p.command,/🐍/u);c.onFinish('0');},async write(){count++;return {};}};
 assert.equal(await core.runTerminalCommand(valid,'fixture',['printf','🐍'],opts),'');assert.equal(count,1);
});
test('variable descriptions reject malformed Unicode before native writes or manifest reads',async()=>{
 const api=mockKomodo([]);
 const invalid='app\ud800';
 await assert.rejects(core.writeVariable(api,'CONFIG','{}','create',500,invalid),/description/);
 await assert.rejects(core.writeOwnedVariable(api,'CONFIG','{}','update',500,invalid),/description/);
 await assert.rejects(core.checkVariableOwnership(api,'CONFIG',invalid,500),/description/);
 api.assertDone();
 const manifest={version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema:{version:1,fields:[{key:'A',type:'string'}]}},variable:{name:'CONFIG',description:invalid,fields:{a:'A'}}};
 await assert.rejects(core.generateIntegration(manifest,async()=>assert.fail('unexpected file read')),/description/);
 assert.throws(()=>core.renderVariable('CONFIG','{}',invalid),/TOML string/);
});
