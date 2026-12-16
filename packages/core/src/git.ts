import {absoluteHostPath,assertProtectedPath,command,githubRemoteIdentity,readApprovedFile,type CommandRunner,type PathInfo} from './host.js';
/** Caller provides trusted runner and inspection adapter. No fetch, reset, clone or modification. */
export async function assertTrustedCheckout(runner:CommandRunner,checkout:string,approvedSha:string,remote:string,inspect:(path:string)=>Promise<PathInfo>,owners:readonly number[],timeoutMs:number):Promise<void>{
  absoluteHostPath(checkout);if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(approvedSha))throw new Error('Full approved revision required');
  if(!Array.isArray(owners))throw new Error('Invalid trusted owners');
  const trustedOwners=[...owners];
  await assertProtectedPath(checkout,inspect,trustedOwners);await assertProtectedPath(checkout+'/.git',inspect,trustedOwners);
  const run=(...args:string[])=>command(runner,'git',['--no-replace-objects','--no-optional-locks','-C',checkout,...args],timeoutMs);
  if((await run('rev-parse','--show-toplevel')).trim()!==checkout)throw new Error('Checkout root mismatch');
  if((await run('rev-parse','--verify','HEAD')).trim()!==approvedSha)throw new Error('Checkout revision mismatch');
  const remotes=(await run('config','--local','--get-all','remote.origin.url')).trim().split('\n');
  if(remotes.length!==1||githubRemoteIdentity(remotes[0]!)!==githubRemoteIdentity(remote))throw new Error('Checkout remote mismatch');
  // Git may rewrite a stored origin using url.*.insteadOf (including trusted
  // global configuration). Verify the effective fetch identity as well.
  const effective=(await run('remote','get-url','--all','origin')).trim().split('\n');
  if(effective.length!==1||githubRemoteIdentity(effective[0]!)!==githubRemoteIdentity(remote))throw new Error('Checkout effective remote mismatch');
  // Git status can omit assume-unchanged and skip-worktree entries, even when
  // their working files differ from HEAD. Do not clear flags or refresh the index.
  const tracked=await run('ls-files','-v','-z','--cached');
  if(tracked&&(!tracked.endsWith('\0')||tracked.slice(0,-1).split('\0').some(entry=>!entry.startsWith('H ')||entry.length<3)))throw new Error('Unverifiable tracked Git index entries or index flags');
  if(await run('status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none'))throw new Error('Dirty or untracked checkout');
  // ACLs, ignored files, Git configuration, ancestry and races require caller controls; execute only approved tracked files.
}

/** Execute exactly a caller-approved tracked POSIX script from immutable Git bytes, not a mutable working file.
 * The script must be standalone or explicitly resolve its own dependencies. The caller owns runner permissions,
 * environment, trusted Git object store, working directory and authorization. No fetch or checkout change. */
export async function runApprovedShellScript(runner:CommandRunner,checkout:string,sha:string,path:string,args:readonly string[],timeoutMs:number):Promise<string>{
  if(!Array.isArray(args))throw new Error('Invalid approved script arguments');
  const selectedArgs=[...args];
  if(selectedArgs.some(a=>typeof a!=='string'||a.includes('\0')))throw new Error('Invalid approved script arguments');
  const script=await readApprovedFile(runner,checkout,sha,path,timeoutMs);
  if(script.includes('\0'))throw new Error('Approved shell script is not text');
  return command(runner,'sh',['-s','--',...selectedArgs],timeoutMs,script);
}

/** GNU/Linux filesystem-only preflight. Does not run Git or evaluate its configuration.
 * Caller must verify ACLs, environment/PATH, and isolation; this is not a Git configuration sandbox. */
export async function validateGitMetadata(runner:CommandRunner,options:{checkout:string;owners:readonly number[];trustedAcl:boolean;maxEntries:number;timeoutMs:number}):Promise<void>{
  const {checkout,owners,trustedAcl,maxEntries,timeoutMs}=options;absoluteHostPath(checkout);
  if(/[\uD800-\uDFFF]/u.test(checkout)||trustedAcl!==true||!Array.isArray(owners)||!owners.length||[...owners].some(x=>!Number.isSafeInteger(x)||x<0)||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>100000||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid or unverified Git metadata policy');
  const trustedOwners=[...owners];
  const deadline=performance.now()+timeoutMs;const left=()=>{const ms=Math.ceil(deadline-performance.now());if(ms<1)throw new Error('Git metadata deadline exceeded');return ms;};
  const inspect=async(p:string):Promise<PathInfo>=>{
    const raw=(await command(runner,'sh',['-c',String.raw`set -eu
p=$1
[ ! -L "$p" ] || exit 2
kind=other; if [ -d "$p" ]; then kind=directory; elif [ -f "$p" ]; then kind=file; fi
printf '%s\n' "$kind"; stat -c '%u %a' -- "$p"; realpath -e -- "$p"`,'sh',p],left())).trimEnd().split('\n');
    const meta=/^(\d+) ([0-7]{1,4})$/.exec(raw[1]??'');if(raw.length!==3||!meta||!['directory','file','other'].includes(raw[0]??''))throw new Error('Unverifiable Git path metadata');return {canonical:raw[2]!,kind:raw[0] as PathInfo['kind'],uid:Number(meta[1]),mode:parseInt(meta[2]!,8)};
  };
  await assertProtectedPath(checkout,inspect,trustedOwners);await assertProtectedPath(checkout+'/.git',inspect,trustedOwners);
  const metadata=checkout+'/.git';
  // Reject unsafe metadata before opening the local configuration. In particular,
  // a FIFO or externally linked config must never be read by a privileged runner.
  const raw=await command(runner,'find',['-P',metadata,'-printf','%y\t%U\t%m\t%n\t%p\\0'],left());const lines=raw.slice(0,-1).split('\0');if(!raw.endsWith('\0')||lines.length>maxEntries)throw new Error('Git metadata enumeration incomplete or over limit');const seen=new Map<string,string>();
  for(const line of lines){const m=/^([df])\t(\d+)\t([0-7]{1,4})\t(\d+)\t([^\x00-\x1f\x7f]+)$/.exec(line);if(!m||!trustedOwners.includes(Number(m[2]))||(parseInt(m[3]!,8)&0o022)!==0||(m[1]==='f'&&m[4]!=='1')||/[\uD800-\uDFFF\uFFFD]/u.test(m[5]!)||!(m[5]===metadata||m[5]!.startsWith(metadata+'/'))||seen.has(m[5]!))throw new Error('Unsafe Git metadata entry (type, owner, permissions, links or path)');seen.set(m[5]!,m[1]!);}
  if(seen.get(metadata)!=='d'||seen.get(metadata+'/config')!=='f'||seen.get(metadata+'/HEAD')!=='f'||seen.get(metadata+'/objects')!=='d')throw new Error('Incomplete or invalid Git metadata enumeration');
  // No git config invocation. Reject indirect layouts and any GIT_* environment overrides.
  for(const x of ['commondir','gitdir','worktrees','objects/info/alternates','objects/info/http-alternates','config.worktree'])if(seen.has(metadata+'/'+x))throw new Error('External Git metadata reference');
  await command(runner,'sh',['-c',String.raw`set -eu
p=$1
environment=$(env) || exit 31
if printf '%s\n' "$environment" | grep -q '^GIT_[A-Za-z0-9_]*='; then exit 31; else [ "$?" -eq 1 ] || exit 31; fi
[ -f "$p/config" ] && [ ! -L "$p/config" ] || exit 33
# Reject BOMs, control bytes, continuations, include/includeIf sections,
# and external worktree configuration. Git allows an assignment immediately
# after a section header; fail closed on that form rather than miss an inline
# worktree assignment. This is a conservative check, not a full Git parser.
# Match literal brackets with POSIX bracket expressions. GNU awk expands
# octal escapes before parsing regexes, creating an unmatched opening bracket.
LC_ALL=C awk 'BEGIN {bad=0} {
 l=tolower($0); printable=l; gsub(/[ \t\r]/,"",printable)
 if (printable ~ /[[:cntrl:]]/ || l ~ /\357\273\277/ || l ~ /\\[[:space:]]*$/ || l ~ /^[[:space:]]*[[][[:space:]]*include/ || l ~ /^[[:space:]]*worktree[[:space:]]*([=]|$)/) bad=1
 if (l ~ /^[[:space:]]*[[]/ && l !~ /^[[:space:]]*[[][^]]+[]][[:space:]]*([#;].*)?$/) bad=1
} END {exit bad}' "$p/config"`,'sh',metadata],left());
}
