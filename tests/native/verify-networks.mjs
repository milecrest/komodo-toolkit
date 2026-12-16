// Repository-local native acceptance test. Run only on an explicitly disposable Docker daemon.
// The test owns the labelled fixture; the toolkit functions themselves remain read-only.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {command,inspectDocker,assertDockerContext,verifyDockerNetwork,findDockerNetworkConflicts} from '../../packages/core/dist/index.js';
import {localCommandRunner} from '../../packages/core/dist/local-command.js';
const context=process.env.TOOLKIT_NATIVE_DOCKER_CONTEXT;
if(process.env.TOOLKIT_NATIVE_DISPOSABLE_DOCKER!=='yes'||!context)throw new Error('Explicit disposable Docker confirmation and context required');
for(const name of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])if(process.env[name])throw new Error('Unset Docker endpoint overrides before this local verification');
const run=localCommandRunner({maxOutputBytes:1048576});
await assertDockerContext(run,context,15000);
const host=await command(run,'docker',['context','inspect',context,'--format','{{.Endpoints.docker.Host}}'],15000);
assert.match(host.trim(),/^unix:\/\//,'Local Unix-socket Docker context required');
const expectedDaemonId=(await command(run,'docker',['info','--format','{{.ID}}'],15000)).trim();
assert.ok(expectedDaemonId);
const opts={expectedDaemonId,timeoutMs:30000};
const token='toolkit-native-'+randomUUID();const label='io.komodo-toolkit.test';
const created=[];
const v4='192.0.2.0/24',v6='fd00:7e57:17::/64';
const cleanupErrors=[];
let failure;
try{
 // Fail on a pre-existing conflict; never delete or reconfigure existing networks.
 assert.deepEqual(await findDockerNetworkConflicts(run,{...opts,proposed:[v4,v6]}),[]);
 const id=(await command(run,'docker',['network','create','--driver','bridge','--internal','--ipv6','--subnet',v4,'--subnet',v6,'--label',`${label}=${token}`,token],30000)).trim();
 assert.match(id,/^[a-f0-9]{64}$/);created.push(id);
 const reads=[];const checkedRun=(exe,args,options)=>{assert.equal(exe,'docker');assert.ok(args[0]==='info'||(args[0]==='network'&&['ls','inspect'].includes(args[1])));reads.push([...args]);return run(exe,args,options);};
 const required={driver:'bridge',internal:true,enableIPv6:true,subnets:[v4,v6]};
 const net=await verifyDockerNetwork(checkedRun,{...opts,network:token,expect:required});assert.equal(net.id,id);
 const conflicts=await findDockerNetworkConflicts(checkedRun,{...opts,proposed:['192.0.2.128/25','fd00:7e57:17::/80']});
 assert.equal(conflicts.filter(c=>c.networkId===id).length,2);
 assert.deepEqual(await findDockerNetworkConflicts(checkedRun,{...opts,proposed:[v4,v6],exclude:[{id,expect:required}]}),[]);
 await assert.rejects(verifyDockerNetwork(checkedRun,{...opts,network:id,expect:{internal:false}}));
 await assert.rejects(findDockerNetworkConflicts(checkedRun,{...opts,proposed:[v4],expectedDaemonId:'incorrect-daemon'}));
 assert.ok(reads.length>0);
 console.log('Actual Docker IPv4/IPv6 network, fresh enumeration, exclusions, daemon identity and read-only behavior passed.');
}catch(e){failure=e;}
finally{
 for(const id of created){try{
  assert.equal((await command(run,'docker',['info','--format','{{.ID}}'],15000)).trim(),expectedDaemonId);
  const n=await inspectDocker(run,'network',id,15000);assert.equal(n.Id,id);assert.equal(n.Name,token);assert.equal(n.Labels?.[label],token);
  await command(run,'docker',['network','rm',id],15000);
 }catch(e){cleanupErrors.push(new Error(`Owned test network cleanup unconfirmed: ${id}`));}}
}
if(failure||cleanupErrors.length)throw new AggregateError([...(failure?[failure]:[]),...cleanupErrors],'Native Docker network verification failed');
