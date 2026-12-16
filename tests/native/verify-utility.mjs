// Repository-local release gate, not a distributed CLI. Run only on an isolated, local Docker daemon.
// Requires an independently verified, already available immutable utility image; never downloads it.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, chmod, rm, realpath, stat } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { assertDockerContext, assertLocalImage, assertPinnedImage, runUtility, runUtilityWithFiles, parseStrictJson } from '../../packages/core/dist/index.js';
import { localCommandRunner } from '../../packages/core/dist/local-command.js';

const image=process.env.TOOLKIT_NATIVE_UTILITY_IMAGE;
const context=process.env.TOOLKIT_NATIVE_DOCKER_CONTEXT;
if(process.env.TOOLKIT_NATIVE_DISPOSABLE_DOCKER!=='yes'||!image||!context)throw new Error('Explicit disposable Docker confirmation, pinned image and context required');
for(const name of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])if(process.env[name])throw new Error('Unset Docker endpoint overrides before this local verification');
assertPinnedImage(image);
const run=localCommandRunner({maxOutputBytes:1_048_576});
await assertDockerContext(run,context,15000);
const info=await run('docker',['context','inspect',context,'--format','{{.Endpoints.docker.Host}}'],{timeoutMs:15000});
assert.equal(info.code,0);assert.match(info.stdout.trim(),/^unix:\/\//,'Local Unix-socket Docker context required');
await assertLocalImage(run,image,15000);
const work=await realpath(await mkdtemp(join(tmpdir(),'toolkit-native-utility-')));
try{
 const file=join(work,'fixture.txt');await writeFile(file,'fixture-only\n',{mode:0o644});await chmod(file,0o644);
 const probe=String.raw`import os,sys,json,yaml,tomllib
with open('/input/fixture.txt','r') as f: assert f.read()=='fixture-only\n'
assert sys.stdin.read()=='public UTF-8: 🐍\n'
assert os.getuid()==65532 and os.getgid()==65532
assert sys.version_info[:2]==(3,12)
assert yaml.safe_load('x: [1, 2]')=={'x':[1,2]}
assert tomllib.loads('x = 1')=={'x':1}
status=dict(line.strip().split(':',1) for line in open('/proc/self/status') if ':' in line)
assert int(status['CapEff'].strip(),16)==0 and status['NoNewPrivs'].strip()=='1'
assert os.statvfs('/').f_flag & os.ST_RDONLY
assert os.statvfs('/input/fixture.txt').f_flag & os.ST_RDONLY
assert set(os.listdir('/sys/class/net'))=={'lo'}
for path in ['/tmp/toolkit-test','/work/toolkit-test']:
    with open(path,'w') as f: f.write('temporary')
print(json.dumps({'ok':True}))
`;
 const result=await runUtility(run,image,['python3','-c',probe],30000,'public UTF-8: 🐍\n',[{source:file,target:'/input/fixture.txt'}]);
 assert.deepEqual(parseStrictJson(result),{ok:true});assert.equal(await readFile(file,'utf8'),'fixture-only\n');
 console.log('Actual digest-pinned utility execution, restrictive container settings and read-only mount passed.');
}finally{await rm(work,{recursive:true,force:true});}

// The source files are on this runner; the operation streams, with no host bind mounts.
const staging=await realpath(await mkdtemp(join(homedir(),'toolkit-native-stage-')));
try {
 const large='x'.repeat(40000)+'🐍';await writeFile(join(staging,'large'),large,{mode:0o600});await writeFile(join(staging,'small'),'fixture-only\n',{mode:0o600});
 const result=await runUtilityWithFiles(run,{image,files:[{source:join(staging,'large'),destination:'nested/large'},{source:join(staging,'small'),destination:'small'}],argv:['python3','-c',"import os,pathlib; assert os.getuid()==65532; assert pathlib.Path('small').read_text()=='fixture-only\\n'; assert pathlib.Path('nested/large').read_bytes()==b'x'*40000+'🐍'.encode(); print('verified')"],owners:[...new Set([0,process.getuid(),(await stat(homedir())).uid])],trustedAcl:true,maxBytes:100000,timeoutMs:30000});
 assert.equal(result,'verified\n');console.log('Actual pinned utility multi-file archive extraction and >24KiB data passed.');
}finally{await rm(staging,{recursive:true,force:true});}
