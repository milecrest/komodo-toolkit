import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fingerprint,shouldPublish} from '../scripts/jsr-package.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),'toolkit-package-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('package filter handles mixed pushes, deleted code and unrelated files', t=>{
  const cwd=scratch(t);
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'});
  const put=(path,contents)=>writeFileSync(join(cwd,path),contents);
  git('init','-q');
  const commit=()=>{
    git('add','.');
    git('-c','user.name=fixture','-c','user.email=fixture@example.org','-c','commit.gpgsign=false','commit','-qm','fixture');
    return git('rev-parse','HEAD').trim();
  };
  const check=base=>execFileSync('bash',[resolve('scripts/package-inputs.sh'),base],{cwd,encoding:'utf8'}).trim();
  mkdirSync(join(cwd,'packages/core/src'),{recursive:true});
  put('packages/core/src/code.ts','a');
  const base=commit();
  put('README.md','documentation');
  put('packages/core/src/notes.md','more docs');
  put('test.mjs','test');
  const docs=commit();
  assert.equal(check(base),'changed=false');
  mkdirSync(join(cwd,'packages/core/native'));
  put('packages/core/native/acl-reader.zig','a');
  const reader=commit();
  assert.equal(check(docs),'changed=true');
  put('packages/core/native/acl-reader.zig','b');
  commit();
  assert.equal(check(reader),'changed=true');
  put('packages/core/src/code.ts','b');
  const code=commit();
  assert.equal(check(base),'changed=true');
  assert.equal(check(docs),'changed=true');
  rmSync(join(cwd,'packages/core/src/code.ts'));
  commit();
  assert.equal(check(code),'changed=true');
  assert.equal(check('0'.repeat(40)),'changed=true');
});

test('package fingerprint changes for runtime, declarations and export changes', t=>{
  const dir=scratch(t);
  const hash=()=>fingerprint(dir,{type:'module'});
  assert.throws(hash,/Incomplete/);
  const put=(file,value)=>writeFileSync(join(dir,file),value);
  put('index.js','a'); put('index.d.ts','b');
  const before=hash();
  put('index.js','c');
  assert.notEqual(hash(),before);
  const current=hash();
  put('index.d.ts','d');
  assert.notEqual(hash(),current);
  assert.notEqual(hash(),fingerprint(dir,{type:'module',exports:{}}));
});

test('JSR tracks numeric prereleases independently of latest and ignores identical builds and older runs', async()=>{
  const version=(run,char)=>'0.1.0-dev.'+run+'.h'+char.repeat(24);
  const a=version(9,'a'), b=version(10,'b');
  const lookup=(candidate,status,versions={[b]:{},[a]:{},'0.0.1':{}})=>shouldPublish(candidate,async(url,options)=>{
    assert.equal(url,'https://jsr.io/@milecrest/komodo-toolkit/meta.json');
    assert.equal(options.redirect,'error');
    return new Response(JSON.stringify({scope:'milecrest',name:'komodo-toolkit',latest:'0.0.1',versions}),{status});
  });
  assert.equal(await lookup(a,404),true);
  assert.equal(await lookup(a,200,{}),true);
  assert.equal(await lookup(a,200),false);
  assert.equal(await lookup(b,200),false);
  assert.equal(await lookup(version(8,'c'),200),false);
  assert.equal(await lookup(version(11,'b'),200),false);
  assert.equal(await lookup(version(11,'a'),200),true);
  for (const code of [401,403,429,500]) await assert.rejects(lookup(a,code),/lookup failed/);
  await assert.rejects(lookup(a,200,[]),/Invalid JSR metadata/);
});
