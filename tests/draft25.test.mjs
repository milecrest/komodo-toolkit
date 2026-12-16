import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,stat,rm,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {localCommandRunner} from '../packages/core/dist/local-command.js';
import {runUtilityWithFiles} from '../packages/core/dist/index.js';
const image='ghcr.io/example/utility@sha256:'+'c'.repeat(64);
const id='d'.repeat(64);
const base={image,files:[{source:'/protected/file',destination:'file'}],argv:['true'],owners:[0],trustedAcl:true,maxBytes:1024,timeoutMs:5000};
const ok=(stdout='')=>({code:0,stdout,stderr:''});

test('staging checks live immutable-ID absence even when removal fails, retaining both errors',async()=>{
 for(const removal of ['nonzero','rejected','malformed'])for(const observation of ['absent','present','failed','malformed']){
  let name;const calls=[];const budgets=[];
  const runner=async(exe,args,options)=>{calls.push([exe,...args]);if(exe==='sh'){name=args[args.indexOf('--name')+1];return {code:27,stdout:'',stderr:''};}
   budgets.push(options.timeoutMs);
   if(args[1]==='inspect')return ok(JSON.stringify([{Id:id,Name:'/'+name,Config:{Labels:{'io.komodo-toolkit.operation':name}}}]));
   if(args[0]==='rm'){
    assert.deepEqual(args,['rm','--force',id]);
    if(removal==='rejected')throw new Error('synthetic-private');
    return removal==='nonzero'?{code:1,stdout:'',stderr:'synthetic-private'}:{code:0,stdout:null,stderr:''};
   }
   assert.deepEqual(args,['ps','--all','--quiet','--no-trunc','--filter','id='+id]);
   if(observation==='failed')return {code:1,stdout:'',stderr:'synthetic-private'};
   return ok(observation==='absent'?'':observation==='present'?id+'\n':'unexpected output');
  };
  await assert.rejects(runUtilityWithFiles(runner,base),e=>e.message.includes('exit 27')&&e.message.includes('removal request failed or unconfirmed')&&!e.message.includes('synthetic-private')&&(observation==='absent'?e.message.includes('container absence confirmed by live ID query'):e.message.includes('container cleanup unconfirmed')));
  assert.equal(calls.length,4);assert.equal(calls.filter(c=>c[1]==='rm').length,1);assert.ok(budgets.every((b,i)=>b>0&&b<=5000&&(i===0||b<=budgets[i-1])));
 }
});

test('staging normalizes tar ownership without changing data, archive size, or extracted mode',async()=>{
 const dir=await mkdtemp(join(homedir(),'toolkit-stage25-'));const oldPath=process.env.PATH,oldTmp=process.env.TMPDIR;
 try{
  const bin=join(dir,'bin'),scratch=join(dir,'scratch'),file=join(dir,'file'),dest=join(dir,'input');await mkdir(bin);await mkdir(scratch);await writeFile(file,'fixture 🐍\n',{mode:0o640});
  await writeFile(join(bin,'docker'),`#!/usr/bin/env python3
import io,os,sys,tarfile,subprocess,hashlib
args=sys.argv[1:]
if args[0]!='run': sys.exit(1)
i=args.index('python3'); data=sys.stdin.buffer.read(); expected=args[i+3]
assert hashlib.sha256(data).hexdigest()==expected
assert len(data)==2048
with tarfile.open(fileobj=io.BytesIO(data),mode='r:') as t:
 members=t.getmembers(); assert len(members)==1
 m=members[0]; assert m.name=='nested/file' and m.uid==0 and m.gid==0 and m.uname=='' and m.gname=='' and m.mode==0o600
 assert t.extractfile(m).read()=='fixture 🐍\\n'.encode()
code=args[i+2].replace('/work/input',${JSON.stringify(dest)})
result=subprocess.run(['python3','-c',code,*args[i+3:]],input=data)
sys.exit(result.returncode)
`,{mode:0o700});
  process.env.PATH=bin+':'+oldPath;process.env.TMPDIR=scratch;
  const run=localCommandRunner({maxOutputBytes:65536});const owners=[...new Set([0,process.getuid(),(await stat(homedir())).uid])];
  const result=await runUtilityWithFiles(run,{...base,files:[{source:file,destination:'nested/file'}],owners,argv:['python3','-c','import pathlib,sys; p=pathlib.Path("nested/file"); assert p.stat().st_mode & 0o777 == 0o600; sys.stdout.write(p.read_text())']});
  assert.equal(result,'fixture 🐍\n');assert.equal((await stat(file)).mode&0o777,0o640);assert.deepEqual(await readdir(scratch),[]);
 }finally{process.env.PATH=oldPath;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;await rm(dir,{recursive:true,force:true});}
});
