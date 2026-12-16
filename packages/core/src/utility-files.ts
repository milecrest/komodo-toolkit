import {absoluteHostPath,command,inspectDocker,utilityArgs,type CommandRunner} from './host.js';
import {relativePath} from './manifest.js';
// Only a bounded private archive is streamed. The extraction code runs inside the existing Python image.
const extract=String.raw`import hashlib,io,json,os,pathlib,subprocess,sys,tarfile
expected,limit,count,argv,marker,timeout_ms=sys.argv[1:]
limit=int(limit); count=int(count); argv=json.loads(argv)
archive=sys.stdin.buffer.read(limit+1048577)
if len(archive)>limit+1048576 or hashlib.sha256(archive).hexdigest()!=expected: raise SystemExit('Archive transfer verification failed')
base=pathlib.Path('/work/input'); base.mkdir(mode=0o700)
seen=set(); size=0
with tarfile.open(fileobj=io.BytesIO(archive),mode='r:') as tar:
    for member in tar:
        path=pathlib.PurePosixPath(member.name)
        name=str(path)
        if not member.isreg() or path.is_absolute() or '..' in path.parts or name!=member.name or name in seen or any(name.startswith(x+'/') or x.startswith(name+'/') for x in seen): raise SystemExit('Unsafe archive member')
        size+=member.size
        if size>limit or len(seen)>=count or member.size<0: raise SystemExit('Archive size limit exceeded')
        out=base.joinpath(*path.parts); out.parent.mkdir(parents=True,exist_ok=True)
        data=tar.extractfile(member).read(member.size+1)
        if len(data)!=member.size: raise SystemExit('Incomplete archive member')
        with out.open('xb') as f: f.write(data)
        out.chmod(0o600); seen.add(name)
if len(seen)!=count: raise SystemExit('Incomplete archive')
os.chdir(base)
# The Docker CLI may disappear without stopping the container. A second,
# in-container watchdog bounds the command even in that case. The host runner
# still enforces the overall deadline (including packing and transfer).
try:
    result=subprocess.run(argv,timeout=int(timeout_ms)/1000)
    status=result.returncode if result.returncode>=0 else 128-result.returncode
except subprocess.TimeoutExpired:
    status=124
# The leading newline is our separator, not part of caller output. A successful
# Docker exit without this final per-invocation marker is not completion evidence.
print('\n'+marker+':'+str(status),flush=True)
raise SystemExit(status)
`;
// Fixed list of tools actually used by the staging script; never accept a
// diagnostic tool name or shell fragment supplied by container output.
const stagingTools=['docker','tar','mktemp','stat','realpath','dirname','cut','wc','sha256sum','head','mkdir','rm'] as const;
const stage=String.raw`set -eu
owners=$1; max=$2; count=$3; pairs=$4; argv=$5; marker=$6; limit_ms=$7; preflight=$8; shift 8
# Check all prerequisites before allocating temporary storage or invoking Docker.
missing=0
for tool in ${stagingTools.join(' ')}; do
    if ! command -v "$tool" >/dev/null 2>&1; then printf '%s:MISSING_TOOL:%s\n' "$preflight" "$tool" >&2; missing=1; fi
done
[ "$missing" = 0 ] || exit 127
# The terminal runner may impose RLIMIT_FSIZE on every descendant file, not
# just captured output. Never raise it. POSIX ulimit reports 512-byte blocks;
# treating a host shell with larger blocks as 512 is conservative.
file_budget=$((max+1048576))
file_blocks=$(ulimit -f) || exit 30
case "$file_blocks" in
    unlimited) ;;
    ''|*[!0-9]*) exit 30;;
    *) if [ "$(printf %s "$file_blocks" | wc -c)" -le 5 ] && [ "$((file_blocks*512))" -lt "$file_budget" ]; then file_budget=$((file_blocks*512)); fi;;
esac
umask 077
work=$(mktemp -d -t toolkit-stage.XXXXXXXXXX)
cleanup() { status=$?; trap - EXIT; if ! rm -rf -- "$work"; then printf 'TOOLKIT_STAGE_CLEANUP_FAILED:%s\n' "$status" >&2; exit 125; fi; exit "$status"; }
trap cleanup EXIT
trap 'exit 125' HUP INT TERM
mkdir "$work/staged"
printf '%s\n' "$pairs" > "$work/pairs"
: > "$work/names"
check_path() {
    p=$1; kind=$2
    [ ! -L "$p" ] || exit 20
    if [ "$kind" = file ]; then [ -f "$p" ] || exit 21; else [ -d "$p" ] || exit 21; fi
    [ "$(realpath -e -- "$p")" = "$p" ] || exit 22
    metadata=$(stat -c '%u %a' -- "$p") || exit 22
    uid=$(printf '%s' "$metadata" | cut -d ' ' -f 1); perms=$(printf '%s' "$metadata" | cut -d ' ' -f 2)
    case " $owners " in *" $uid "*) ;; *) exit 23;; esac
    [ "$((0$perms & 022))" -eq 0 ] || exit 24
}
total=0; actual=0; archive_size=1024
while IFS="$(printf '\t')" read -r src dst; do
    dir=$(dirname -- "$src")
    while :; do check_path "$dir" directory; [ "$dir" != / ] || break; dir=$(dirname -- "$dir"); done
    check_path "$src" file
    [ "$(stat -c %h -- "$src")" = 1 ] || exit 25
    size=$(stat -c %s -- "$src"); [ "$size" -le "$((max-total))" ] || exit 26
    # USTAR with one-block records: one header and padded data per regular file,
    # plus two terminating zero blocks. Refuse before copying a file that would
    # make the archive exceed the inherited conservative file-size budget.
    archive_size=$((archive_size+512+((size+511)/512)*512))
    if [ "$archive_size" -gt "$file_budget" ]; then printf 'TOOLKIT_STAGE_FILE_LIMIT\n' >&2; exit 30; fi
    before=$(sha256sum < "$src"); mkdir -p -- "$work/staged/$(dirname -- "$dst")"
    # Bound the actual copy even if another authorized writer modifies the source concurrently.
    head -c "$((size+1))" -- "$src" > "$work/staged/$dst"
    [ "$(stat -c %s -- "$work/staged/$dst")" = "$size" ] || exit 27
    [ "$(sha256sum < "$work/staged/$dst")" = "$before" ] || exit 27
    [ "$(sha256sum < "$src")" = "$before" ] || exit 27
    printf '%s\n' "$dst" >> "$work/names"
    total=$((total+size)); actual=$((actual+1))
done < "$work/pairs"
[ "$actual" = "$count" ] || exit 28
# GNU tar emits only independent regular-file members from our private copies.
# Normalize archive ownership, as the consumer does. The receiver creates
# its own non-root files and never restores host ownership or permissions.
tar --format=ustar --blocking-factor=1 --no-recursion --verbatim-files-from --owner=0 --group=0 --numeric-owner -cf "$work/archive" -C "$work/staged" -T "$work/names"
[ "$(stat -c %s -- "$work/archive")" = "$archive_size" ] || exit 29
digest=$(sha256sum < "$work/archive" | cut -d ' ' -f 1)
docker "$@" "$digest" "$max" "$count" "$argv" "$marker" "$limit_ms" < "$work/archive"
`;
/** Non-secret regular files on the selected runner, not bind mounts or Core text transfer.
 * Requires GNU host tools, trusted source ancestry/ACLs, an immutable Python utility image,
 * and a caller-selected daemon. The command runs in /work/input. No implicit pulls or host Python. */
export async function runUtilityWithFiles(runner:CommandRunner,options:{image:string;files:readonly {source:string;destination:string}[];argv:readonly string[];owners:readonly number[];trustedAcl:boolean;maxBytes:number;timeoutMs:number}):Promise<string>{
  const {image,files,argv,owners,trustedAcl,maxBytes,timeoutMs}=options;
  if(typeof image!=='string'||!Array.isArray(argv)||[...argv].some(a=>typeof a!=='string'||/[\uD800-\uDFFF]/u.test(a)))throw new Error('Invalid utility image or argument encoding');
  const args=utilityArgs(image,['python3','-c',extract]);utilityArgs(image,argv);
  if(trustedAcl!==true||!Array.isArray(files)||!files.length||files.length>128||!Array.isArray(owners)||!owners.length||[...owners].some(n=>!Number.isSafeInteger(n)||n<0)||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>16*1024*1024||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw new Error('Invalid or untrusted utility staging request');
  const paths:string[]=[];const pairs:string[]=[];
  for(const f of files){if(!f||typeof f!=='object')throw new Error('Invalid utility file');absoluteHostPath(f.source);if(/[\uD800-\uDFFF]/u.test(f.source))throw new Error('Invalid source encoding');relativePath(f.destination);if(f.destination.length>200||f.destination.split('/').some((p:string)=>p.length>100)||paths.some(p=>p===f.destination||p.startsWith(f.destination+'/')||f.destination.startsWith(p+'/')))throw new Error('Conflicting or oversized archive destination');paths.push(f.destination);pairs.push(f.source+'\t'+f.destination);}
  const name='toolkit-'+crypto.randomUUID(),label='io.komodo-toolkit.operation';
  const marker='TOOLKIT_STAGE_COMPLETE_'+crypto.randomUUID().replace(/-/g,'');
  // Host-only evidence: do not pass this marker to the container. Container
  // output must never be sufficient to classify a failure as pre-launch.
  const preflight='TOOLKIT_STAGE_PREFLIGHT_'+crypto.randomUUID().replace(/-/g,'');
  let message='Utility staging or execution failed; completion may be uncertain';
  let missingTools:string[]|undefined;
  try{
    const result=await runner('sh',['-c',stage,'sh',owners.join(' '),String(maxBytes),String(files.length),pairs.join('\n'),JSON.stringify(argv),marker,String(timeoutMs),preflight,'run','--name',name,'--label',`${label}=${name}`,'--log-driver=none',...args.slice(1)],{timeoutMs});
    if(result&&Number.isSafeInteger(result.code)&&result.code>=0&&result.code<=255&&typeof result.stdout==='string'&&typeof result.stderr==='string'){
      const cleanup=/^TOOLKIT_STAGE_CLEANUP_FAILED:(\d+)$/m.exec(result.stderr);
      if(cleanup)message=`Utility operation exit ${cleanup[1]}; temporary archive cleanup failed`;
      else if(result.code===127&&result.stdout===''){
        // Recognize only our own exact, per-invocation preflight messages.
        // Unexpected output cannot authorize skipping the normal cleanup path.
        const lines=result.stderr.endsWith('\n')?result.stderr.slice(0,-1).split('\n'):[];
        const prefix=preflight+':MISSING_TOOL:';
        const tools=lines.map(line=>line.startsWith(prefix)?line.slice(prefix.length):'');
        if(tools.length&&tools.every(tool=>(stagingTools as readonly string[]).includes(tool))&&new Set(tools).size===tools.length)missingTools=tools;
        else message='Utility staging or execution failed (exit 127)';
      }
      else if(result.code===30&&/^TOOLKIT_STAGE_FILE_LIMIT$/m.test(result.stderr))message='Utility staging archive exceeds inherited runner file-size limit';
      else if(result.code===0){
        const frame='\n'+marker+':0\n';
        if(result.stdout.endsWith(frame)&&!result.stdout.slice(0,-frame.length).includes(marker+':'))return result.stdout.slice(0,-frame.length);
        message='Utility staging or execution failed: completion marker missing or invalid';
      }
      else message=`Utility staging or execution failed (exit ${result.code})`;
    }
  }catch{/* Never expose arbitrary runner errors or partial transport output. */}
  if(missingTools)throw new Error(`Utility staging missing required host tools: ${missingTools.join(', ')}; staging not started`);
  let cleanup='Owned container cleanup unconfirmed';
  try{
    const deadline=performance.now()+Math.min(timeoutMs,5000);
    const left=()=>{const n=Math.ceil(deadline-performance.now());if(n<1)throw new Error('Cleanup deadline exceeded');return n;};
    const info=await inspectDocker(runner,'container',name,left());const labels=(info.Config as {Labels?:Record<string,unknown>}|undefined)?.Labels;
    // Remove the immutable full ID, not the name: a later name reuse must not remove another container.
    if(info.Name!==`/${name}`||labels?.[label]!==name||typeof info.Id!=='string'||! /^[a-f0-9]{64}$/.test(info.Id))throw new Error('Container ownership mismatch');
    let removalAcknowledged=false;
    try{await command(runner,'docker',['rm','--force',info.Id],left());removalAcknowledged=true;}catch{/* The container may already have disappeared through --rm. */}
    cleanup=removalAcknowledged?'Owned container removal requested; container cleanup unconfirmed':'Owned container removal request failed or unconfirmed; container cleanup unconfirmed';
    // As in the consumer, check absence even if the removal response failed.
    // Only use the positively owned full ID and remaining cleanup budget.
    // No mutation retry, and do not claim that an unacknowledged rm succeeded.
    const remaining=await command(runner,'docker',['ps','--all','--quiet','--no-trunc','--filter',`id=${info.Id}`],left());
    if(remaining==='')cleanup=removalAcknowledged?'Owned container removal confirmed by live ID query':'Owned container removal request failed or unconfirmed; container absence confirmed by live ID query';
  }catch{/* No broad cleanup or assumption of absence. */}
  throw new Error(`${message}; ${cleanup} (${name}); temporary archive cleanup may be uncertain`);
}
