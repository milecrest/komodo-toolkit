import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,stat,chmod} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {redact,redactDiagnostic,diagnosticText,writeRemoteFileAtomic} from '../packages/core/dist/index.js';
const run=localCommandRunner({maxOutputBytes:128000});

test('enhanced diagnostics conceal encryption keys in env, inline, JSON, YAML and partial output',()=>{
 const raw='APP_ENCRYPTION_KEY=synthetic-one\n{"encryption_key":"synthetic-two\\\"quoted"}\nencryption-key: |\n  synthetic-three\n  synthetic-four\nERROR: ENCRYPTION_KEY=synthetic-five\nexport ENCRYPTION_KEY="synthetic-six\nsynthetic-seven';
 const sanitized=redactDiagnostic(raw);
 for(const name of ['one','two','three','four','five','six','seven'])assert.ok(!sanitized.includes('synthetic-'+name),sanitized);
 assert.equal(redactDiagnostic('ENCRYPTION_MODE=enabled\nKEY_COUNT=2'),'ENCRYPTION_MODE=enabled\nKEY_COUNT=2');
 assert.equal(redact('ENCRYPTION_KEY=synthetic-one'),'ENCRYPTION_KEY=synthetic-one');
 assert.ok(!diagnosticText('ENCRYPTION_KEY=synthetic-one',25).includes('synthetic'));
});

async function fixture(fn){
 const dir=await mkdtemp(join(homedir(),'toolkit-publish28-'));
 try{const bin=join(dir,'bin');await mkdir(bin);const path=join(dir,'settings');const owners=[...new Set([0,process.getuid(),(await stat(homedir())).uid])];const options={path,contents:'approved🐍\n',mode:0o600,owners,trustedAcl:true,timeoutMs:5000};
 const runner=(exe,args,o)=>run('env',[`PATH=${bin}:/usr/bin:/bin`,exe,...args],o);
 await fn(dir,bin,path,options,runner);
 }finally{await rm(dir,{recursive:true,force:true});}
}

test('remote file publication verifies exact destination even if publication tool falsely reports success',async()=>{
 await fixture(async(dir,bin,path,options,runner)=>{
  await writeFile(join(bin,'ln'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  await assert.rejects(writeRemoteFileAtomic(runner,options),/exit 21|exit 29/);
  await assert.rejects(stat(path),{code:'ENOENT'});
  await writeFile(path,'original',{mode:0o600});
  await writeFile(join(bin,'mv'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  await assert.rejects(writeRemoteFileAtomic(runner,{...options,replace:true}),/exit 29/);
  assert.equal(await readFile(path,'utf8'),'original');
  assert.ok(!(await readdir(dir)).some(x=>x.startsWith('.toolkit-write.')));
 });
});

test('remote publication detects changed destination permissions or content without deleting published files',async()=>{
 await fixture(async(dir,bin,path,options,runner)=>{
  await writeFile(path,'original',{mode:0o600});
  await writeFile(join(bin,'mv'),'#!/bin/sh\n/bin/mv "$@" || exit $?\nfor dest do :; done\nchmod 644 -- "$dest"\n',{mode:0o700});
  await assert.rejects(writeRemoteFileAtomic(runner,{...options,replace:true}),/exit 29/);
  assert.equal(await readFile(path,'utf8'),options.contents);
  assert.equal((await stat(path)).mode&0o777,0o644);
  await writeFile(join(bin,'mv'),'#!/bin/sh\n/bin/mv "$@" || exit $?\nfor dest do :; done\nprintf corrupted > "$dest"\n',{mode:0o700});
  await assert.rejects(writeRemoteFileAtomic(runner,{...options,replace:true}),/exit 29/);
  assert.equal(await readFile(path,'utf8'),'corrupted');
  assert.ok(!(await readdir(dir)).some(x=>x.startsWith('.toolkit-write.')));
 });
});

// Read access after publication is not required: the verified inode was opened
// before chmod, and the destination metadata is checked against that inode.
test('remote publication retains support for explicitly selected non-readable file modes',async()=>{
 await fixture(async(dir,bin,path,options,runner)=>{
  await writeRemoteFileAtomic(runner,{...options,mode:0});
  assert.equal((await stat(path)).mode&0o777,0);
  await chmod(path,0o600);assert.equal(await readFile(path,'utf8'),options.contents);
  await writeRemoteFileAtomic(runner,{...options,mode:0o200,replace:true,contents:'second'});
  assert.equal((await stat(path)).mode&0o777,0o200);
  await chmod(path,0o600);assert.equal(await readFile(path,'utf8'),'second');
 });
});
