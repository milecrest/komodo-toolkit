import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const name = '@milecrest/komodo-toolkit';
const dev = /^0\.1\.0-dev\.([1-9]\d*)\.h([a-f0-9]{24})$/;
const output = line => {
  console.log(line);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line + '\n');
};

export function fingerprint(directory, exports) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(exports));
  const files = readdirSync(directory).sort();
  if (!files.includes('index.js') || !files.includes('index.d.ts')) throw Error('Incomplete core build');
  for (const file of files) {
    if (!/^[a-z0-9-]+\.(js|d\.ts)$/.test(file)) throw Error('Unexpected build output: ' + file);
    hash.update(JSON.stringify([file,createHash('sha256').update(readFileSync(join(directory,file))).digest('hex')]));
  }
  return hash.digest('hex');
}

// Optional JSR subpath, included in the same fingerprint as the core modules.
// Static Linux binaries travel inside the module, including in offline Action bundles.
function packAclReader(dist) {
  const temp = mkdtempSync(join(tmpdir(),'toolkit-acl-'));
  try {
    const readers = [];
    for (const arch of ['x86_64','aarch64']) {
      const bin = join(temp,arch);
      execFileSync(resolve('scripts/jsr/node_modules/@ryoppippi/zig-linux-x64/zig'), [
        'build-exe','packages/core/native/acl-reader.zig','-target',arch+'-linux',
        // The reader performs synchronous syscalls and never starts threads or unwinds.
        '-O','ReleaseSmall','-static','-fstrip','-fsingle-threaded','-fno-unwind-tables',
        '--cache-dir',join(temp,'cache'),'-femit-bin='+bin
      ], {stdio:'inherit'});
      const bytes = readFileSync(bin);
      const payload = bytes.toString('base64');
      console.log(`ACL reader ${arch}: ${bytes.length} bytes, ${payload.length} base64 characters`);
      readers.push(payload, createHash('sha256').update(bytes).digest('hex'));
    }
    writeFileSync(join(dist,'acl-reader.js'), `import {verifyProtectedPathAcl as verify} from './host-checks.js';
const readers = ${JSON.stringify(readers)};
export function verifyProtectedPathAcl(runner, options) {
  return verify(runner, options, readers);
}
`);
    writeFileSync(join(dist,'acl-reader.d.ts'),
      "export {verifyProtectedPathAcl} from './host-checks.js';\n");
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}

function pack(destination, run) {
  if (!/^[1-9]\d*$/.test(run)) throw Error('Expected a positive workflow run number');
  const stage = resolve(destination,'package');
  mkdirSync(stage);
  const dist = join(stage,'dist');
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc','-p','packages/core','--removeComments','--outDir',dist], {stdio:'inherit'});
  packAclReader(dist);
  const exports = {'.':'./dist/index.js'};
  for (const file of readdirSync(dist).sort().filter(f=>f.endsWith('.js'))) {
    const stem = file.slice(0,-3);
    const path = join(dist,file);
    readFileSync(join(dist,stem+'.d.ts'));
    writeFileSync(path,'// @ts-self-types="./'+stem+'.d.ts"\n'+readFileSync(path,'utf8'));
    exports['./'+stem] = './dist/'+file;
  }
  const digest = fingerprint(dist,exports);
  const version = '0.1.0-dev.' + run + '.h' + digest.slice(0,24);
  const config = {name, version, exports, license:'MIT', nodeModulesDir:'manual',
    publish:{include:['dist','LICENSE','README.md','deno.json']}};
  writeFileSync(join(stage,'deno.json'),JSON.stringify(config,null,2)+'\n');
  copyFileSync('packages/core/LICENSE',join(stage,'LICENSE'));
  copyFileSync('packages/core/README.md',join(stage,'README.md'));
  // Type-check node: imports with locked declarations, outside the publish allowlist.
  for (const dep of ['@types/node','undici-types']) {
    cpSync('scripts/jsr/node_modules/'+dep,join(stage,'node_modules',dep),{recursive:true});
  }
  const deno = resolve('scripts/jsr/node_modules/@deno/linux-x64-glibc/deno');
  const options = {cwd:stage,stdio:'inherit'};
  execFileSync(deno,['publish','--dry-run'],options);
  execFileSync(deno,['eval','--check','--ext=ts',`
    import * as core from './dist/index.js';
    import {ensureTrueNasDataset} from './dist/truenas.js';
    if (typeof ensureTrueNasDataset !== 'function' || 'ensureTrueNasDataset' in core) throw Error('Invalid optional TrueNAS export');
    import {verifyProtectedPathAcl} from './dist/acl-reader.js';
    // Exercise the production size guard, including shell quoting and both
    // layers of base64. Only the Komodo terminal endpoint is replaced locally.
    const run = core.terminalCommandRunner({
      async execute_server_terminal({command}, callbacks) {
        console.log('ACL terminal command bytes: ' + new TextEncoder().encode(command).length);
        const result = await new Deno.Command('sh', {args:['-c',command]}).output();
        const stdout = new TextDecoder().decode(result.stdout);
        for (const line of stdout.trimEnd().split('\\n')) callbacks.onLine(line);
        callbacks.onFinish(String(result.code));
      },
      async write() { return {}; }
    }, 'local', {maxOutputBytes:32768,maxInputBytes:24576,cleanupMs:1000});
    const policy = {path:'/etc/passwd',kind:'file' as const,owners:[0],filesystems:['ext2/ext3','xfs','btrfs','overlayfs','tmpfs'],timeoutMs:10000};
    await verifyProtectedPathAcl(run,policy);
    await verifyProtectedPathAcl(run,{...policy,path:'/etc',kind:'directory'});
    const corrupt: typeof run = (exe,args,options) =>
      run(exe,args.map(item => /^[a-f0-9]{64}$/.test(item) ? '0'.repeat(64) : item),options);
    await verifyProtectedPathAcl(corrupt,policy).then(
      () => { throw Error('Accepted corrupt ACL reader'); },
      error => { if (!String(error).includes('acl_reader_integrity')) throw error; }
    );
    const {generateIntegration} = core;
    import {parseStrictJson} from './dist/json.js';
    if (typeof generateIntegration !== 'function' || parseStrictJson('true') !== true) throw Error('Invalid JSR exports');
  `],options);
  output('version='+version);
  output('stage='+stage);
  output('digest='+digest);
}

export async function shouldPublish(version, request = fetch) {
  const candidate = dev.exec(version);
  if (!candidate) throw Error('Invalid development version');
  const response = await request('https://jsr.io/'+name+'/meta.json', {
    redirect:'error', signal:AbortSignal.timeout(30000), cache:'no-store'
  });
  if (response.status === 404) return true;
  if (!response.ok) throw Error('JSR lookup failed, HTTP '+response.status);
  const meta = await response.json();
  if ('@'+meta.scope+'/'+meta.name !== name || !meta.versions ||
      typeof meta.versions !== 'object' || Array.isArray(meta.versions)) throw Error('Invalid JSR metadata');
  // JSR's latest stable version does not track development prereleases.
  const current = Object.keys(meta.versions).map(v=>dev.exec(v)).filter(Boolean)
    .sort((a,b)=>Number(b[1])-Number(a[1]))[0];
  if (!current) return true;
  return Number(candidate[1]) > Number(current[1]) && candidate[2] !== current[2];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , operation, argument, run] = process.argv;
  if (operation === 'pack') pack(argument,run);
  else if (operation === 'check') output('publish=' + await shouldPublish(argument));
  else throw Error('Unknown package operation');
}
