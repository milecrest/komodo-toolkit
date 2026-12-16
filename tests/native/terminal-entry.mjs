// Manual test on a disposable server explicitly selected by the fixture's source configuration.
// No settings are saved, published, deployed or entered as secrets.
import {readJsonVariable} from '../../packages/core/dist/komodo.js';
import {validateConfiguration} from '../../packages/core/dist/schema.js';
import {terminalCommandRunner} from '../../packages/core/dist/terminal-runner.js';
import {collectTerminalConfiguration} from '../../packages/core/dist/terminal.js';
const settings=await readJsonVariable(komodo,'TOOLKIT_NATIVE_FIXTURE_SETTINGS',5000,v=>validateConfiguration({version:1,fields:[{key:'port',type:'integer',required:true,min:1,max:65535},{key:'server',type:'string',required:true}]},v));
if(!settings)throw new Error('Fixture settings missing');
const run=terminalCommandRunner(komodo,settings.server,{maxOutputBytes:4096,maxInputBytes:1024,cleanupMs:10000});
const expected='first\n\nsecond\r\n🐍';
const output=await run('sh',['-c','cat; printf "%s" "fixture-error" >&2; exit 7'],{stdin:expected,timeoutMs:15000});
if(output.code!==7||output.stdout!==expected||output.stderr!=='fixture-error')throw new Error('Native command transport failed');
const proposed=await collectTerminalConfiguration(komodo,settings.server,{version:1,fields:[{key:'port',type:'integer',required:true,min:1,max:65535}]},{port:settings.port},{timeoutMs:120000,cleanupMs:10000,maxOutputChars:16000,maxInputChars:128,confirm:true,onTerminal:name=>console.log('Open fixture terminal: '+name+'; enter :default and then yes')});
if(proposed?.port!==settings.port)throw new Error('Fixture form not confirmed with original value');
console.log('TOOLKIT_NATIVE_TERMINAL_OK');
