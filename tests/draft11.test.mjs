import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {terminalCommandRunner,collectTerminalConfiguration} from '../packages/core/dist/index.js';
import {mockTerminal} from '../packages/testkit/dist/index.js';

// Test the actual generated command against a real canonical/noncanonical Linux PTY.
// Only the Core client callbacks and native protocol wrapper are simulated.
test('long native command payload survives a real Linux PTY without canonical truncation',async()=>{
 let init, cleanup=0;
 const client={async execute_server_terminal(p,c){init=p.init.command;
  const result=JSON.parse(execFileSync('python3',['tests/native/pty-shell.py'],{input:JSON.stringify({init,command:p.command}),encoding:'utf8',timeout:8000,maxBuffer:2_000_000}));
  for(const line of result.lines)c.onLine(line);c.onFinish(result.code);
 },async write(){cleanup++;return {};}};
 const run=terminalCommandRunner(client,'fixture',{maxOutputBytes:32_000,maxInputBytes:12_000,cleanupMs:1000});
 const value='ab🐍\n'.repeat(1200);
 assert.deepEqual(await run('sh',['-c','cat; printf "%s" done >&2; exit 7'],{stdin:value,timeoutMs:10000}),{stdout:value,stderr:'done',code:7});
 assert.match(init,/stty -icanon -echo/);assert.equal(cleanup,1);
});
test('terminal mock recognizes the noncanonical shell without weakening terminal ownership checks',async()=>{
 const fixture=mockTerminal('fixture',[{command:()=>true,exitCode:'0'}]);
 await fixture.execute_server_terminal({server:'fixture',terminal:'owned',command:'fixture',init:{command:"sh -c 'stty -icanon -echo min 1 time 0 || exit 125; exec sh'",recreate:'Never'}},{onLine(){},onFinish(){}});
 await fixture.write('DeleteTerminal',{target:{type:'Server',params:{server:'fixture'}},terminal:'owned'});fixture.assertDone();
});
test('form rejects an oversized native prompt before opening a terminal, and a possibly truncated canonical answer',async()=>{
 const opts={timeoutMs:1000,cleanupMs:1000,maxOutputChars:10000,maxInputChars:10000,onTerminal(){}};
 const schema={version:1,fields:[{key:'NAME',type:'string',label:'x'.repeat(4000),required:true}]};
 const never={async execute_server_terminal(){assert.fail('oversized prompt sent');},async write(){assert.fail('unexpected cleanup');}};
 await assert.rejects(collectTerminalConfiguration(never,'fixture',schema,{},opts),/canonical input budget/);
 let cleanup=0;const client={async execute_server_terminal(p,c){const marker=p.command.match(/__TOOLKIT_[a-f0-9]+__:/)[0];c.onLine(marker+Buffer.from('a'.repeat(4095)).toString('base64'));c.onFinish('0');},async write(){cleanup++;return {};}};
 await assert.rejects(collectTerminalConfiguration(client,'fixture',{version:1,fields:[{key:'NAME',type:'string',required:true}]},{},opts),/oversized terminal input/);assert.equal(cleanup,1);
});
