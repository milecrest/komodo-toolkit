// Repository-local acceptance test. Deliberately uses a disposable rootful Docker daemon.
// A caller-approved, pinned tools image is the synthetic Periphery filesystem: it has
// Docker CLI, POSIX sh and GNU coreutils/tar. It is NOT an additional toolkit image.
// The mounted socket grants daemon authority to this trusted test container only.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {command,inspectDocker,assertDockerContext,assertPinnedImage,assertLocalImage,runUtilityWithFiles} from '../../packages/core/dist/index.js';
import {localCommandRunner} from '../../packages/core/dist/local-command.js';
const context=process.env.TOOLKIT_NATIVE_DOCKER_CONTEXT;
const utility=process.env.TOOLKIT_NATIVE_UTILITY_IMAGE;
const agentImage=process.env.TOOLKIT_NATIVE_AGENT_TOOLS_IMAGE;
if(process.env.TOOLKIT_NATIVE_DISPOSABLE_DOCKER!=='yes'||!context||!utility||!agentImage)throw new Error('Disposable rootful daemon confirmation, context and two reviewed pinned images required');
for(const k of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])if(process.env[k])throw new Error('Unset Docker endpoint overrides');
assertPinnedImage(utility);assertPinnedImage(agentImage);
const run=localCommandRunner({maxOutputBytes:1048576});
await assertDockerContext(run,context,15000);
const host=(await command(run,'docker',['context','inspect',context,'--format','{{.Endpoints.docker.Host}}'],15000)).trim();
assert.match(host,/^unix:\/\/\/[A-Za-z0-9_./-]+$/,'Local Unix-socket Docker context required');
const socket=host.slice(7);assert.ok((await lstat(socket)).isSocket(),'Existing direct Unix socket required');
await assertLocalImage(run,utility,15000);await assertLocalImage(run,agentImage,15000);
const daemon=(await command(run,'docker',['info','--format','{{.ID}}'],15000)).trim();assert.ok(daemon);
const name='toolkit-agent-fixture-'+randomUUID(),label='io.komodo-toolkit.test';
const source='/work/'+name;let id, failure;const cleanup=[];
try{
 id=(await command(run,'docker',['run','--detach','--rm','--pull=never','--name',name,'--label',`${label}=${name}`,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=0:0','--pids-limit=64','--memory=256m','--tmpfs','/work:rw,noexec,nosuid,nodev,size=8m,mode=0700','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777','--mount',`type=bind,src=${socket},dst=/var/run/docker.sock,readonly`,'--env','DOCKER_HOST=unix:///var/run/docker.sock','--env','HOME=/tmp','--entrypoint','sh',agentImage,'-c','while :; do sleep 60; done'],30000)).trim();
 assert.match(id,/^[a-f0-9]{64}$/);
 const agent=await inspectDocker(run,'container',id,15000);
 assert.equal(agent.Id,id);assert.equal(agent.Name,'/'+name);assert.equal(agent.Config?.Labels?.[label],name);
 const remote=(exe,args,opts)=>run('docker',['exec','-i',id,exe,...args],opts);
 assert.equal((await command(remote,'docker',['info','--format','{{.ID}}'],15000)).trim(),daemon,'Agent CLI must reach the same verified daemon');
 // All file creation happens inside the fixture agent, not on the Docker host.
 await command(remote,'sh',['-c','set -eu; umask 077; mkdir "$1"; head -c 70000 /dev/zero | tr "\\000" x > "$1/large"; printf "%s" "fixture-only" > "$1/small"','sh',source],15000);
 // A normal bind mount of the agent-only source must fail on the daemon.
 // Use the native error from Docker and never mount the host root or write a host file.
 const bind=await run('docker',['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532','--mount',`type=bind,src=${source}/small,dst=/input/fixture,readonly`,'--entrypoint','sh',utility,'-c','exit 0'],{timeoutMs:15000});
 assert.notEqual(bind.code,0);assert.match(bind.stderr,/bind source path does not exist/i,'Native Docker must establish that agent-only source is not a daemon-host path');
 const args={image:utility,files:[{source:source+'/large',destination:'nested/large'},{source:source+'/small',destination:'small'}],argv:['python3','-c',"import os,pathlib; assert os.getuid()==65532 and os.getgid()==65532; assert pathlib.Path('small').read_bytes()==b'fixture-only'; assert pathlib.Path('nested/large').read_bytes()==b'x'*70000; assert set(os.listdir('/sys/class/net'))=={'lo'}; assert os.statvfs('/').f_flag & os.ST_RDONLY; print('verified')"],owners:[0],trustedAcl:true,maxBytes:100000,timeoutMs:30000};
 const staged=await runUtilityWithFiles(remote,args);assert.equal(staged,'verified\n');
 // An insufficient limit must refuse without modifying the original source files.
 await assert.rejects(runUtilityWithFiles(remote,{...args,maxBytes:1}));
 assert.equal((await command(remote,'stat',['-c','%s',source+'/large'],15000)).trim(),'70000');
 assert.equal((await command(run,'docker',['info','--format','{{.ID}}'],15000)).trim(),daemon);
 console.log('Actual pinned utility staging from a disjoint disposable agent filesystem passed.');
}catch(e){failure=e;}
finally{
 try{
  if(id){assert.equal((await command(run,'docker',['info','--format','{{.ID}}'],15000)).trim(),daemon);const agent=await inspectDocker(run,'container',id,15000);assert.equal(agent.Id,id);assert.equal(agent.Name,'/'+name);assert.equal(agent.Config?.Labels?.[label],name);await command(run,'docker',['rm','--force',id],15000);}
  else if(failure)throw new Error('Agent creation outcome unconfirmed; inspect only the unique labelled fixture '+name);
 }catch(e){cleanup.push(e);}
}
if(failure||cleanup.length)throw new AggregateError([...(failure?[failure]:[]),...cleanup],'Disjoint utility acceptance failed');
