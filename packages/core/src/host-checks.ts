import {absoluteHostPath,assertPinnedImage,command,inspectDocker,type CommandRunner} from './host.js';
import {sha256HexUtf8} from './action.js';
import {parseStrictJson} from './json.js';
/** POSIX executable discovery; fixed script with caller args, no evaluation of tool names. */
export async function requireHostTools(runner:CommandRunner,tools:readonly string[],timeoutMs:number):Promise<void>{
  if(!Array.isArray(tools)||!tools.length||[...tools].some(t=>typeof t!=='string'||! /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(t)))throw new Error('Invalid tool name');
  await command(runner,'sh',['-c','for tool do command -v "$tool" >/dev/null 2>&1 || exit 1; done','sh',...tools],timeoutMs);
}
/** Scoped Linux flock for one argv operation. Caller owns protected lock file and parent; never delete lock file. */
export async function runLocked(runner:CommandRunner,lockPath:string,argv:readonly string[],timeoutMs:number,waitSeconds:number):Promise<string>{
  absoluteHostPath(lockPath);if(!argv.length||!argv[0]||argv[0].startsWith('-')||!Number.isSafeInteger(waitSeconds)||waitSeconds<0||waitSeconds*1000>=timeoutMs)throw new Error('Invalid lock request');
  return command(runner,'flock',['-w',String(waitSeconds),'--',lockPath,...argv],timeoutMs);
}
/** Validate the selected Docker context and daemon version; no context switching. */
export async function assertDockerContext(runner:CommandRunner,expected:string,timeoutMs:number):Promise<string>{
  if(!expected||/\s/.test(expected))throw new Error('Expected Docker context required');
  if((await command(runner,'docker',['context','show'],timeoutMs)).trim()!==expected)throw new Error('Docker context mismatch');
  const version=(await command(runner,'docker',['version','--format','{{.Server.Version}}'],timeoutMs)).trim();if(!version||/\s/.test(version))throw new Error('Docker daemon version unavailable');return version;
}
/** Pull only by digest; check the local daemon reports the exact repository digest. */
export async function pullPinnedImage(runner:CommandRunner,image:string,timeoutMs:number):Promise<void>{
  assertPinnedImage(image);await command(runner,'docker',['pull',image],timeoutMs);await assertLocalImage(runner,image,timeoutMs);
}
export async function assertLocalImage(runner:CommandRunner,image:string,timeoutMs:number):Promise<void>{
  assertPinnedImage(image);const result=await inspectDocker(runner,'image',image,timeoutMs);
  if(!Array.isArray(result.RepoDigests)||!result.RepoDigests.includes(image))throw new Error('Local image repository digest mismatch');
}
/** Native Compose config check, with explicit caller-selected project and file. */
export async function validateCompose(runner:CommandRunner,compose:readonly string[],project:string,file:string,timeoutMs:number):Promise<void>{
  absoluteHostPath(file);if(!/^[a-z0-9][a-z0-9_-]*$/.test(project)||!(JSON.stringify(compose)==='["docker","compose"]'||JSON.stringify(compose)==='["docker-compose"]'))throw new Error('Invalid Compose selection');
  await command(runner,compose[0]!,[...compose.slice(1),'-p',project,'-f',file,'config','--quiet'],timeoutMs);
}
/** Read selected mount identity with native findmnt; does not infer permissions or change mounts. */
export async function assertMount(runner:CommandRunner,path:string,expected:{target:string;source?:string;fstype?:string},timeoutMs:number):Promise<void>{
  absoluteHostPath(path);if(expected.target!=='/')absoluteHostPath(expected.target);
  const data=parseStrictJson(await command(runner,'findmnt',['--json','--target',path,'--output','TARGET,SOURCE,FSTYPE'],timeoutMs)) as {filesystems?:{target?:string;source?:string;fstype?:string}[]};
  const list=data?.filesystems;if(!Array.isArray(list)||list.length!==1||list[0]?.target!==expected.target||(expected.source!==undefined&&list[0]?.source!==expected.source)||(expected.fstype!==undefined&&list[0]?.fstype!==expected.fstype))throw new Error('Mount identity mismatch');
}
/** Conservative Linux POSIX ACL check. Reject named users/groups or default ACLs. NFSv4 is not supported by this helper. */
export async function assertNoExtendedPosixAcl(runner:CommandRunner,path:string,timeoutMs:number):Promise<void>{
  absoluteHostPath(path);const raw=await command(runner,'getfacl',['--omit-header','--absolute-names','--',path],timeoutMs);
  const lines=raw.split('\n').filter(x=>x.trim());
  if(lines.length!==3||!['user','group','other'].every(k=>lines.filter(x=>new RegExp(`^${k}::[r-][w-][x-]$`).test(x)).length===1))throw new Error('Extended or unknown ACL');
}
/** Compare IPv4/IPv6 CIDRs using Python standard library, including overlap and strict network address checks. */
export async function cidrOverlap(runner:CommandRunner,a:string,b:string,timeoutMs:number):Promise<boolean>{
  if(![a,b].every(s=>typeof s==='string'&&s.length<=80&&/^[0-9a-fA-F:.]+\/[0-9]{1,3}$/.test(s)))throw new Error('Invalid CIDR');
  const output=(await command(runner,'python3',['-c','import ipaddress,sys; a,b=map(ipaddress.ip_network,sys.argv[1:]); print("true" if a.version==b.version and a.overlaps(b) else "false")',a,b],timeoutMs)).trim();if(output!=='true'&&output!=='false')throw new Error('Unexpected CIDR probe result');return output==='true';
}

/** Native Python lstat/realpath adapter for caller-selected POSIX host paths. No chmod or mkdir. */
export async function inspectHostPath(runner:CommandRunner,path:string,timeoutMs:number):Promise<import('./host.js').PathInfo>{
  if(path!=='/')absoluteHostPath(path);
  const script='import os,stat,json,sys; p=sys.argv[1]; s=os.lstat(p); m=s.st_mode; print(json.dumps(dict(canonical=os.path.realpath(p),kind="symlink" if stat.S_ISLNK(m) else "directory" if stat.S_ISDIR(m) else "file" if stat.S_ISREG(m) else "other",uid=s.st_uid,mode=stat.S_IMODE(m))))';
  const value=parseStrictJson(await command(runner,'python3',['-c',script,path],timeoutMs)) as Record<string,unknown>;
  if(!value||typeof value.canonical!=='string'||!['directory','file','symlink','other'].includes(String(value.kind))||typeof value.uid!=='number'||!Number.isSafeInteger(value.uid)||value.uid<0||typeof value.mode!=='number'||!Number.isSafeInteger(value.mode)||value.mode<0||value.mode>0o7777)throw new Error('Invalid path inspection response');
  return {canonical:value.canonical,kind:value.kind as import('./host.js').PathInfo['kind'],uid:value.uid,mode:value.mode};
}
/** Inspect only a selected Docker network and return its configured CIDRs, not a global inventory. */
export async function dockerNetworkCidrs(runner:CommandRunner,network:string,timeoutMs:number):Promise<string[]>{
  const doc=await inspectDocker(runner,'network',network,timeoutMs);
  if(doc.Name!==network&&doc.Id!==network)throw new Error('Docker network identity mismatch');
  const ipam=doc.IPAM as {Config?:unknown}|undefined;
  if(!ipam||!Array.isArray(ipam.Config))throw new Error('Missing network IPAM configuration');
  const result:string[]=[];
  for(const item of ipam.Config){
    if(!item||typeof item!=='object'||typeof item.Subnet!=='string')throw new Error('Invalid network subnet');
    if(!await cidrOverlap(runner,item.Subnet,item.Subnet,timeoutMs))throw new Error('Invalid network subnet');
    result.push(item.Subnet);
  }
  return result;
}
/** Test exact TCP bind availability or connectivity on the runner's own network namespace.
 * No lingering listener; bind success is only a point-in-time observation. Literal IPs avoid DNS ambiguity.
 */
export async function probeTcp(runner:CommandRunner,mode:'bind'|'connect',ip:string,port:number,timeoutMs:number):Promise<boolean>{
  if(!['bind','connect'].includes(mode)||typeof ip!=='string'||ip.length>80||! /^[a-fA-F0-9:.]+$/.test(ip)||!Number.isSafeInteger(port)||port<1||port>65535||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2_147_483_647)throw new Error('Invalid TCP probe');
  const script=String.raw`import socket,ipaddress,sys,errno
mode,raw,port,timeout=sys.argv[1:]
ip=ipaddress.ip_address(raw)
with socket.socket(socket.AF_INET if ip.version==4 else socket.AF_INET6,socket.SOCK_STREAM) as s:
    s.settimeout(float(timeout))
    try:
        if mode=='bind': s.bind((str(ip),int(port))); s.listen(1)
        else: s.connect((str(ip),int(port)))
        print('true')
    except (TimeoutError,ConnectionRefusedError): print('false')
    except OSError as e:
        if mode=='bind' and e.errno==errno.EADDRINUSE: print('false')
        elif mode=='connect' and e.errno in (errno.ENETUNREACH,errno.EHOSTUNREACH): print('false')
        else: raise
`;
  const out=(await command(runner,'python3',['-c',script,mode,ip,String(port),String(timeoutMs/2000)],timeoutMs)).trim();
  if(out!=='true'&&out!=='false')throw new Error('Unexpected TCP probe response');return out==='true';
}

/** GNU/Linux remote publication. Caller provides trusted ACL/ancestry policy; no actual secrets. */
export async function writeRemoteFileAtomic(runner:CommandRunner,options:{path:string;contents:string;mode:number;replace?:boolean;owners:readonly number[];trustedAcl:boolean;timeoutMs:number}):Promise<void>{
  const {path,contents,mode,replace,owners,trustedAcl,timeoutMs}=options;absoluteHostPath(path);
  if(/[\uD800-\uDFFF]/u.test(path)||typeof contents!=='string'||/[\0\uD800-\uDFFF]/u.test(contents)||new TextEncoder().encode(contents).length>24576||!Number.isSafeInteger(mode)||mode<0||mode>0o777||(mode&0o022)!==0||(replace!==undefined&&typeof replace!=='boolean')||trustedAcl!==true||!Array.isArray(owners)||!owners.length||[...owners].some(n=>!Number.isSafeInteger(n)||n<0)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid or untrusted remote file request');
  // GNU stat defaults to lstat; exact destination flags -T prevent directory-target semantics.
  const script=String.raw`set -eu
p=$1; mode=$2; replace=$3; owners=$4; expected_size=$5; expected_hash=$6; dir=$(dirname -- "$p")
check_path() {
  entry=$1; kind=$2
  [ ! -L "$entry" ] || exit 20
  if [ "$kind" = d ]; then [ -d "$entry" ] || exit 21; else [ -f "$entry" ] || exit 21; fi
  meta=$(stat -c '%u %a' -- "$entry") || exit 22
  uid=$(printf '%s' "$meta" | cut -d ' ' -f 1); perms=$(printf '%s' "$meta" | cut -d ' ' -f 2)
  case " $owners " in *" $uid "*) ;; *) exit 23;; esac
  [ "$((0$perms & 022))" -eq 0 ] || exit 24
}
walk=$dir
while :; do check_path "$walk" d; [ "$walk" != / ] || break; walk=$(dirname -- "$walk"); done
[ "$(realpath -e -- "$dir")" = "$dir" ] || exit 25
if [ -e "$p" ] || [ -L "$p" ]; then [ "$replace" = yes ] || exit 26; check_path "$p" f; fi
umask 077
file=$(mktemp -- "$dir/.toolkit-write.XXXXXXXXXX")
cleanup() { status=$?; trap - EXIT; if ! rm -f -- "$file"; then printf 'TOOLKIT_FILE_CLEANUP_FAILED:%s\n' "$status" >&2; exit 125; fi; exit "$status"; }
trap cleanup EXIT
trap 'exit 27' HUP INT TERM
# Read at most one byte beyond the expected UTF-8 length. An adapter that
# sends excess input cannot fill the destination filesystem before validation.
head -c "$((expected_size+1))" > "$file"
[ "$(wc -c < "$file" | tr -d ' ')" = "$expected_size" ] || exit 28
[ "$(sha256sum < "$file" | cut -d ' ' -f 1)" = "$expected_hash" ] || exit 28
# Keep a read descriptor open before applying even non-readable modes. The
# destination must be the same verified inode, not a separately opened path.
exec 3< "$file"
expected_inode=$(stat -c '%d:%i' -- "$file") || exit 28
chmod "$mode" -- "$file"
if [ "$replace" = yes ]; then
  if [ -e "$p" ] || [ -L "$p" ]; then check_path "$p" f; fi
  mv -T -- "$file" "$p"
else
  ln -T -- "$file" "$p"
fi
# Confirm the published destination, not just the temporary source or exit status.
# A failure here is uncertain publication, never authorization to delete the destination.
check_path "$p" f
expected_metadata="$expected_inode:$mode:$expected_size"
[ "$(stat -c '%d:%i:%a:%s' -- "$p")" = "$expected_metadata" ] || exit 29
[ "$(sha256sum <&3 | cut -d ' ' -f 1)" = "$expected_hash" ] || exit 29
[ "$(stat -c '%d:%i:%a:%s' -- "$p")" = "$expected_metadata" ] || exit 29
exec 3<&-
`;
  const ownerList=owners.join(' ');const deadline=performance.now()+timeoutMs;const digest=await sha256HexUtf8(contents);const left=Math.ceil(deadline-performance.now());if(left<1)throw new Error('Remote write deadline exceeded before execution');
  const size=new TextEncoder().encode(contents).length;
  let result;try{result=await runner('sh',['-c',script,'sh',path,mode.toString(8),replace?'yes':'no',ownerList,String(size),digest],{timeoutMs:left,stdin:contents});}catch{throw new Error('Remote file write failed; publication and cleanup may be uncertain');}
  if(!result||!Number.isInteger(result.code)||typeof result.stderr!=='string'||typeof result.stdout!=='string')throw new Error('Unverifiable remote file response; publication and cleanup may be uncertain');
  const cleanup=/^TOOLKIT_FILE_CLEANUP_FAILED:(\d+)$/m.exec(result.stderr);
  if(cleanup)throw new Error(`Remote file operation exit ${cleanup[1]}; temporary file cleanup failed; publication may have occurred`);
  if(result.code!==0)throw new Error(`Remote file operation failed (exit ${result.code}); publication and cleanup may be uncertain`);
}
/** Enumerate missing tools only; no installation or logging. */
export async function missingHostTools(runner:CommandRunner,tools:readonly string[],timeoutMs:number):Promise<string[]>{
  if(!Array.isArray(tools)||!tools.length||[...tools].some(t=>typeof t!=='string'||! /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(t))||new Set(tools).size!==tools.length)throw new Error('Invalid tool list');
  const selected=[...tools];
  const out=await command(runner,'sh',['-c','for tool do if ! command -v "$tool" >/dev/null 2>&1; then printf "%s\\n" "$tool"; fi; done','sh',...selected],timeoutMs);const missing=out?out.trimEnd().split('\n'):[];if(missing.some(t=>!selected.includes(t))||new Set(missing).size!==missing.length)throw new Error('Invalid tool discovery response');return missing;
}

type AclPolicy = {path:string;kind:'file'|'directory';allowMissing?:boolean;owners:readonly number[];allowRunnerUid?:boolean;filesystems:readonly string[];timeoutMs:number};
/** Read-only GNU/Linux ACL and protected-ancestry evidence. Explicit filesystem
 * allowlist; ZFS CLI is needed only on ZFS. Point-in-time evidence, not a lease. */
export async function verifyProtectedPathAcl(runner:CommandRunner,options:AclPolicy):Promise<{runnerUid:number;state:'present'|'absent'}>;
export async function verifyProtectedPathAcl(runner:CommandRunner,options:AclPolicy,readers?:readonly string[]):Promise<{runnerUid:number;state:'present'|'absent'}>{
  const {path,kind,allowMissing=false,owners,allowRunnerUid=false,filesystems,timeoutMs}=options;
  absoluteHostPath(path);
  if(!['file','directory'].includes(kind)||typeof allowMissing!=='boolean'||typeof allowRunnerUid!=='boolean'||!Array.isArray(owners)||!owners.length||[...owners].some(x=>!Number.isSafeInteger(x)||x<0)||!Array.isArray(filesystems)||!filesystems.length||[...filesystems].some(x=>!['zfs','ext2/ext3','xfs','btrfs','tmpfs','overlayfs'].includes(x))||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid ACL verification policy');
  if(readers && readers.length!==4)throw new Error('Invalid packaged ACL readers');
  const result=await runner('sh',['-c',String.raw`set -eu
export LC_ALL=C
p=$1; kind=$2; missing=$3; owners=$4; current=$5; filesystems=$6
uid=$(id -u); dir=$(dirname -- "$p")
[ "$current" != yes ] || owners="$owners $uid"
fail() { printf 'ERROR=%s\n' "$1"; exit 1; }
reader=
if [ "$#" -ne 6 ]; then
  [ "$#" -eq 10 ] || fail acl_reader_integrity
  shift 6
  case "$(uname -m)" in
    x86_64) payload=$1; digest=$2;;
    aarch64) payload=$3; digest=$4;;
    *) fail acl_reader_arch;;
  esac
  [ ! -L /tmp ] && [ "$(stat -c '%u:%a' /tmp)" = 0:1777 ] || fail acl_reader_tmp
  umask 077
  work=$(mktemp -d /tmp/.toolkit-acl.XXXXXXXXXX) || fail acl_reader_tmp
  reader=$work/reader
  trap 'rm -f -- "$reader" && rmdir -- "$work" || exit 1' EXIT
  trap 'exit 1' HUP INT TERM
  [ "$(stat -c '%u:%a' "$work")" = "$uid:700" ] || fail acl_reader_tmp
  printf '%s' "$payload" | base64 -d > "$reader" || fail acl_reader_integrity
  actual=$(sha256sum < "$reader") || fail acl_reader_integrity
  [ "$actual" = "$digest  -" ] || fail acl_reader_integrity
  chmod 500 "$reader" || fail acl_reader_tmp
fi
check_acl() {
  f=$1
  fs=$(stat -f -c %T -- "$f") || fail acl_filesystem
  case " $filesystems " in *" $fs "*) ;; *) fail acl_unsupported;; esac
  case "$fs" in
    zfs)
      command -v findmnt >/dev/null 2>&1 && command -v zfs >/dev/null 2>&1 || fail acl_zfs_tools
      dataset=$(findmnt -n -o SOURCE -T "$f") || fail acl_zfs_source
      dataset=$(printf '%s' "$dataset" | cut -d '[' -f 1)
      case "$dataset" in ""|*[!a-zA-Z0-9_./:-]*) fail acl_zfs_source;; esac
      acl=$(zfs get -H -o value acltype "$dataset") || fail acl_zfs_type
      case "$acl" in off) return 0;; posix|posixacl) ;; *) fail acl_unsupported;; esac;;
    ext2/ext3|xfs|btrfs|tmpfs|overlayfs) ;;
    *) fail acl_unsupported;;
  esac
  if [ -n "$reader" ]; then
    if "$reader" "$f" "$2"; then return 0; else rc=$?; fi
    [ "$rc" != 1 ] || fail acl_extended
    fail acl_reader_unverifiable
  fi
  command -v getfacl >/dev/null 2>&1 || fail acl_getfacl_missing
  a=$(getfacl --omit-header --absolute-names -- "$f") || fail acl_unverifiable
  printf '%s\n' "$a" | awk 'NF { n++; if ($0 ~ /^user::[r-][w-][x-]$/) u++; else if ($0 ~ /^group::[r-][w-][x-]$/) g++; else if ($0 ~ /^other::[r-][w-][x-]$/) o++; else bad=1 } END { exit !(n==3 && u==1 && g==1 && o==1 && !bad) }' || fail acl_extended
}
check_path() {
  f=$1
  [ ! -L "$f" ] || fail env_not_regular
  if [ "$2" = d ]; then [ -d "$f" ] || fail env_not_regular; [ -x "$f" ] || fail acl_unverifiable; else [ -f "$f" ] || fail env_not_regular; fi
  meta=$(stat -c '%u %a' -- "$f") || fail env_metadata
  owner=$(printf '%s' "$meta" | cut -d ' ' -f 1); mode=$(printf '%s' "$meta" | cut -d ' ' -f 2)
  case " $owners " in *" $owner "*) ;; *) fail unauthorized_owner;; esac
  [ "$((0$mode & 022))" -eq 0 ] || fail group_or_world_writable
  check_acl "$f" "$2"
}
[ "$(realpath -e -- "$dir")" = "$dir" ] || fail noncanonical
walk=$dir
while :; do check_path "$walk" d; [ "$walk" != / ] || break; walk=$(dirname -- "$walk"); done
state=absent
if [ -e "$p" ] || [ -L "$p" ]; then
  if [ "$kind" = directory ]; then check_path "$p" d; else check_path "$p" f; fi
  state=present
else [ "$missing" = yes ] || fail env_not_regular; fi
printf 'TOOLKIT_ACL_OK=%s:%s\n' "$uid" "$state"
`,'sh',path,kind,allowMissing?'yes':'no',owners.join(' '),allowRunnerUid?'yes':'no',filesystems.join(' '),...(readers??[])],{timeoutMs});
  if(!result||typeof result.stdout!=='string'||typeof result.stderr!=='string'||!Number.isInteger(result.code))throw new Error('Unverifiable ACL response');
  const match=/^TOOLKIT_ACL_OK=(\d+):(present|absent)\n?$/.exec(result.stdout);
  if(result.code!==0||result.stderr||!match||!Number.isSafeInteger(Number(match[1]))||(!allowMissing&&match[2]!=='present')){
    const reason=/^ERROR=([a-z_]+)\n?$/.exec(result.stdout)?.[1];throw new Error('ACL verification failed'+(reason?': '+reason:''));
  }
  return {runnerUid:Number(match[1]),state:match[2] as 'present'|'absent'};
}
