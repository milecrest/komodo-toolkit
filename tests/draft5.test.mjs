import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { terminalCommandRunner, parseStructuredConfig, command } from '../packages/core/dist/index.js';

// Executes the actual transport wrapper with a real local POSIX shell; only the native API is simulated.
function shellTerminal(transform = lines => lines) {
  const active=new Set();let opens=0;let closes=0;
  return {get counts(){return [opens,closes];},async execute_server_terminal(params,callbacks){
    assert.equal(params.server,'fixture');assert.ok(!params.command.includes('\n'));assert.equal(params.init.recreate,'Never');assert.ok(!active.has(params.terminal));active.add(params.terminal);opens++;
    let out;let code='0';
    try{out=execFileSync('sh',['-c',params.command],{encoding:'utf8',timeout:3000,maxBuffer:5_000_000,stdio:['ignore','pipe','pipe']});}
    catch(e){out=e.stdout??'';code=String(e.status??'1');}
    for(const line of transform(out.split('\n').slice(0,-1)))callbacks.onLine(line+'\r');
    callbacks.onFinish(code);
  },async write(type,params){assert.equal(type,'DeleteTerminal');assert.equal(params.target.params.server,'fixture');assert.ok(active.delete(params.terminal));closes++;return {};}};
}
const settings={maxOutputBytes:64_000,maxInputBytes:12_000,cleanupMs:1000};
test('terminal runner executes literal argv and stdin with real POSIX transport, preserving separate UTF-8 streams and exit status',async()=>{
  const client=shellTerminal();const run=terminalCommandRunner(client,'fixture',settings);
  const input='\ufefffirst\r\nsecond\n\n🐍\0end';const value="'$(exit 9)\n--flag\n\n";
  const r=await run('sh',['-c','cat; printf "%s" "$1" >&2; exit 7','sh',value],{stdin:input,timeoutMs:3000});
  assert.deepEqual(r,{code:7,stdout:input,stderr:value});
  assert.deepEqual(await run('true',[],{timeoutMs:3000}),{code:0,stdout:'',stderr:''});assert.deepEqual(client.counts,[2,2]);
});
test('native terminal runner composes with the existing configuration and host helpers',async()=>{
  const client=shellTerminal();const run=terminalCommandRunner(client,'fixture',settings);
  assert.deepEqual(await parseStructuredConfig('toml','PORT=8080\nNAME="demo"\n',run,3000),{PORT:8080,NAME:'demo'});
  assert.equal(await command(run,'printf',['%s','hello'],3000),'hello');assert.deepEqual(client.counts,[2,2]);
});
test('terminal runner rejects invalid or oversized input before opening a terminal',async()=>{
  const client=shellTerminal();const run=terminalCommandRunner(client,'fixture',{...settings,maxInputBytes:4});
  for(const [exe,args,opts] of [['sh',[],{stdin:'ééé',timeoutMs:1000}],['-bad',[],{timeoutMs:1000}],['printf',['bad\0'],{timeoutMs:1000}],['printf',['\ud800'],{timeoutMs:1000}],['printf',['a'.repeat(50000)],{timeoutMs:1000}]])await assert.rejects(run(exe,args,opts));
  assert.deepEqual(client.counts,[0,0]);
});
test('terminal runner rejects missing, duplicate, corrupt and oversized frames; cleans owned terminal',async()=>{
  for(const transform of [lines=>lines.filter(l=>!l.includes(':C:')),lines=>[...lines,lines.at(-1)],lines=>lines.map(l=>l.includes(':out:')?l.replace(/:out:.*/,':out:!!!'):l),lines=>lines.map(l=>l.includes(':C:')?l.replace(/:\d+:\d+$/,':999999:1'):l)]){
    const client=shellTerminal(transform);await assert.rejects(terminalCommandRunner(client,'fixture',settings)('printf',['hello'],{timeoutMs:3000}));assert.deepEqual(client.counts,[1,1]);
  }
  const client=shellTerminal();await assert.rejects(terminalCommandRunner(client,'fixture',{...settings,maxOutputBytes:10})('printf',['a'.repeat(100)],{timeoutMs:3000}));assert.deepEqual(client.counts,[1,1]);
});
test('terminal runner rejects invalid UTF-8 rather than silently replacing bytes',async()=>{
  const client=shellTerminal();await assert.rejects(terminalCommandRunner(client,'fixture',settings)('printf',['\\377'],{timeoutMs:3000}),/encoding/);assert.deepEqual(client.counts,[1,1]);
});

test('optional generated form binding is only the existing schema, not configuration values or runtime metadata',async()=>{
 const {generateIntegration,collectConfiguration,validateConfiguration,scaffoldIntegration}=await import('../packages/core/dist/index.js');
 const schema={version:1,fields:[{key:'NAME',type:'string',required:true,placeholders:['CHANGEME']},{key:'PORT',type:'integer',default:8080}]};
 const manifest={version:1,application:'fixture',configuration:{path:'config.json',format:'json',schema},form:{schemaOutput:'komodo/form-schema.json'},variable:{name:'SETTINGS',fields:{port:'PORT'},resourceOutput:'komodo/variables.toml'}};
 const read=async()=>'{"NAME":"actual-setting","PORT":9090}';const checked=[];
 const result=await generateIntegration(manifest,read,undefined,{validateResource:async p=>checked.push(p)});
 assert.deepEqual(checked,['komodo/variables.toml']);assert.equal(result.variable.value,'{"port":9090}');
 const binding=JSON.parse(result.files['komodo/form-schema.json']);assert.deepEqual(binding,schema);assert.ok(!result.files['komodo/form-schema.json'].includes('actual-setting'));
 const {mockPrompts}=await import('../packages/testkit/dist/index.js');const io=mockPrompts([{key:'NAME',reply:{kind:'value',value:'CHANGEME'}},{key:'NAME',reply:{kind:'default'}},{key:'PORT',reply:{kind:'default'}}]);
 assert.deepEqual(await collectConfiguration(binding,result.configuration,io,{timeoutMs:1000}),validateConfiguration(schema,result.configuration));io.assertDone();
 const {form,...without}=manifest;const old=await generateIntegration(without,read);assert.equal(old.files['komodo/form-schema.json'],undefined);assert.equal(old.variable.value,result.variable.value);
 await assert.rejects(generateIntegration({...manifest,form:{schemaOutput:'config.json'}},read),/collision/);
 await assert.rejects(scaffoldIntegration(manifest,read,{manifestOutput:'komodo/form-schema.json'}),/collision/);
});
test('placeholder checks are explicit and shared by interactive and noninteractive validation',async()=>{
 const {validateConfiguration,validateSchema}=await import('../packages/core/dist/index.js');const schema={version:1,fields:[{key:'SERVER',type:'string',required:true,placeholders:['CHANGEME','<server>']}]};
 for(const value of ['CHANGEME','<server>'])assert.throws(()=>validateConfiguration(schema,{SERVER:value}),/Placeholder/);
 assert.equal(validateConfiguration(schema,{SERVER:'real-server'}).SERVER,'real-server');
 assert.throws(()=>validateSchema({version:1,fields:[{...schema.fields[0],default:'CHANGEME'}]}),/Placeholder/);
 assert.throws(()=>validateSchema({version:1,fields:[{...schema.fields[0],placeholders:['x','x']}]}),/Invalid placeholders/);
 assert.throws(()=>validateSchema({version:1,fields:[{key:'PORT',type:'integer',placeholders:['0']}]}),/Invalid placeholders/);
});
test('variable identity validation applies even without a generated resource file',async()=>{
 const {generateIntegration,readVariable,writeVariable}=await import('../packages/core/dist/index.js');
 const manifest={version:1,application:'fixture',configuration:{path:'config.json',format:'json',schema:{version:1,fields:[]}},variable:{name:'wrong\nname',fields:{}}};
 await assert.rejects(generateIntegration(manifest,async()=>'{ }'),/Invalid variable name/);
 const client={async read(){assert.fail('Unexpected read');},async write(){assert.fail('Unexpected write');}};
 await assert.rejects(readVariable(client,'bad\nname',1000));await assert.rejects(writeVariable(client,'bad\nname','{}','create',1000));
});

test('native fixture uses one source-controlled configuration and emits an exact projected variable and two separately callable Actions',async()=>{
 const {readFile}=await import('node:fs/promises');const core=await import('../packages/core/dist/index.js');const {localCommandRunner}=await import('../packages/core/dist/local-command.js');
 const manifest=JSON.parse(await readFile('tests/native/manifest.json','utf8'));
 // This verifies the generator and native TOML shape only; actual bundle/runtime test is separate.
 const result=await core.generateIntegration(manifest,p=>readFile(p,'utf8'),async(_entry,source)=>source);
 assert.equal(result.variable.value,'{"port":8080,"server":"toolkit-native-fixture-server"}');assert.ok(!result.variable.value.includes('fixture-only'));
 const files=Object.fromEntries(Object.entries(result.files).filter(([p])=>p.endsWith('.toml')));files['procedure.toml']=await readFile('tests/native/procedure.toml','utf8');
 const parse=t=>core.parseStructuredConfig('toml',t,localCommandRunner({maxOutputBytes:1_000_000}),3000);
 await core.validateResourceFiles(files,['action','variable','procedure'],parse,{references:[{type:'action',name:'toolkit-native-fixture-action'},{type:'action',name:'toolkit-native-fixture-terminal'}]});
 const proc=(await parse(files['procedure.toml'])).procedure[0];assert.equal(proc.config.stage[0].executions[0].execution.params.action,'toolkit-native-fixture-action');assert.equal(proc.config.schedule_enabled,false);
 const actions=(await parse(files['actions.toml'])).action;assert.equal(actions.length,2);assert.ok(actions.every(a=>a.config.run_at_startup===false&&a.config.schedule_enabled===false&&a.config.webhook_enabled===false));
});
