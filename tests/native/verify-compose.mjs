// Repository-local, read-only check of an explicitly selected actual Compose implementation.
// Does not pull images or create projects/containers/networks.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chooseCompatibleCompose,validateCompose} from '../../packages/core/dist/index.js';
import {localCommandRunner} from '../../packages/core/dist/local-command.js';
const mode=process.env.TOOLKIT_NATIVE_COMPOSE_MODE;
assert.ok(mode==='plugin'||mode==='standalone','Select an actual plugin or standalone Compose implementation');
const legacyCompose=mode==='standalone';
const actual=localCommandRunner({maxOutputBytes:1048576});
const calls=[];
const run=(exe,args,opts)=>{
 // Only actual version probes and native Compose config are permitted by this gate.
 const command=exe==='docker'&&args[0]==='compose'?args.slice(1):exe==='docker-compose'?args:null;
 assert.ok(command&&((command.length===2&&command[0]==='version'&&command[1]==='--short')||(command.length===6&&command[0]==='-p'&&command[2]==='-f'&&command[4]==='config'&&command[5]==='--quiet')),'Unexpected native command');
 calls.push([exe,...args]);return actual(exe,args,opts);
};
const options={mode,minimumVersion:'2.0.0',timeoutMs:15000,respectPeriphery:true,legacyCompose};
const expected=legacyCompose?['docker-compose']:['docker','compose'];
assert.deepEqual(await chooseCompatibleCompose(run,options),expected);
assert.deepEqual(await chooseCompatibleCompose(run,{...options,mode:'auto'}),expected);
const before=calls.length;
await assert.rejects(chooseCompatibleCompose(run,{...options,minimumVersion:'999999999.0.0'}),/unavailable or incompatible/);
assert.equal(calls.length,before+1,'Explicit incompatible mode must not fall back');
const work=await realpath(await mkdtemp(join(tmpdir(),'toolkit-native-compose-')));
try{
 const file=join(work,'compose.yaml');
 await writeFile(file,'services:\n  fixture:\n    image: fixture.invalid/example@sha256:0000000000000000000000000000000000000000000000000000000000000000\n',{mode:0o600});
 // Config-only; this reference is intentionally never pulled, built or used to start a container.
 await validateCompose(run,expected,'toolkit-native-compose',file,15000);
 await writeFile(file,'services:\n  fixture: [invalid\n',{mode:0o600});
 await assert.rejects(validateCompose(run,expected,'toolkit-native-compose',file,15000));
 console.log('Actual Compose version selection, alignment, no fallback and native config-only validation passed.');
}finally{await rm(work,{recursive:true,force:true});}
