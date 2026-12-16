import test from 'node:test';
import assert from 'node:assert/strict';
import {bundleAction} from '../packages/core/dist/packaging.js';
const bundled=text=>async()=>({outputFiles:[{text}],metafile:{outputs:{'out.js':{imports:[]}}},warnings:[]});
test('bundled Action must parse as a strict async body, not just a standalone ESM file',async()=>{
  const valid='const value = await Promise.resolve(42); console.log(value);';
  assert.equal(await bundleAction('entry.ts',bundled(valid)),valid);
  for(const source of ['export {};','const a=1; export {a};','import x from "./x.js";','const x = ;','console.log(import.meta.url);','with ({}) {}']){
    await assert.rejects(bundleAction('entry.ts',bundled(source)),/native async Action body/);
  }
  const sentinel='__toolkit_compile_only__';
  delete globalThis[sentinel];
  const code=`globalThis.${sentinel} = true; throw new Error('must not run');`;
  assert.equal(await bundleAction('entry.ts',bundled(code)),code);
  assert.equal(globalThis[sentinel],undefined);
});

import {renderActions,validateResourceReferences} from '../packages/core/dist/resources.js';
test('native identity validation rejects names that Core normalizes or refuses',()=>{
  for(const name of [' app','app ','bad\nname'])assert.throws(()=>renderActions([{name,source:'x'}]),/Invalid/);
  for(const [type,name] of [['stack','App'],['stack','app.name'],['build','_image'],['deployment','-app'],['deployment','app name'],['repo','repo name'],['action',' app'],['variable','bad-name']]){
    assert.throws(()=>validateResourceReferences({[type]:[{name}]},[type]),/Invalid resource reference/);
  }
  for(const [type,name] of [['stack','app_name-1'],['deployment','App.Name'],['repo','repo_name'],['action','App Name'],['variable','APP_SETTINGS']])validateResourceReferences({[type]:[{name}]},[type],[{type,name}]);
});
