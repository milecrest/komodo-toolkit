import { encodeBase64Utf8 } from './action.js';
import { runTerminalCommand, type TerminalClient } from './terminal.js';
import type { CommandRunner } from './host.js';

// A single native terminal operation; private temporary files preserve separate stdout/stderr and
// literal stdin despite PTY newline conversion. This is public/non-secret transport only.
// POSIX sh, mktemp, wc, rm and GNU/BusyBox base64 are required. No Python dependency.
const script = String.raw`set -eu
umask 077
marker=$1
limit=$2
input=$3
shift 3
work=$(mktemp -d -t toolkit-command.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 125' HUP INT TERM
printf '%s' "$input" | base64 -d >"$work/in" || exit 125
# A conservative block limit bounds each output file during execution; exact bytes checked below.
blocks=$(( (limit + 511) / 512 ))
set +e
(ulimit -f "$blocks" || exit 125; "$@") <"$work/in" >"$work/out" 2>"$work/err"
code=$?
set -e
out_size=$(wc -c <"$work/out")
err_size=$(wc -c <"$work/err")
[ "$((out_size + err_size))" -le "$limit" ] || exit 125
# Emit framing only after execution; data is never interpreted as shell or protocol text.
printf '%s:B\n' "$marker"
for kind in out err; do
    base64 -w 76 <"$work/$kind" >"$work/encoded" || exit 125
    while IFS= read -r line || [ -n "$line" ]; do
        printf '%s:%s:%s\n' "$marker" "$kind" "$line"
    done <"$work/encoded"
done
printf '%s:C:%s:%s:%s\n' "$marker" "$code" "$((out_size))" "$((err_size))"
`;

/** Native server terminal adapter for the existing host CommandRunner contract.
 * Inputs/outputs must be non-secret; Komodo may retain commands and PTY history.
 * Use a trusted POSIX host and its trusted PATH/TMPDIR. Cleanup is best effort on timeout.
 * Never use this to transport credentials, or treat terminal deletion as confirmed process termination.
 */
export function terminalCommandRunner(client: TerminalClient, server: string, settings: {
  maxOutputBytes: number; maxInputBytes: number; cleanupMs: number;
}): CommandRunner {
  const {maxOutputBytes, maxInputBytes, cleanupMs} = settings;
  if (typeof server !== 'string' || !server.trim() || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 1_048_576 || !Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1 || maxInputBytes > 24_576 || !Number.isSafeInteger(cleanupMs) || cleanupMs < 1 || cleanupMs > 2_147_483_647) throw new Error('Invalid terminal runner settings');
  const encoder = new TextEncoder();
  return async (executable,args,options) => {
    const stdin=options.stdin??'';
    const argv=[executable,...args];
    if (!executable || executable.startsWith('-') || argv.some(s=>typeof s!=='string'||/[\x00\uD800-\uDFFF]/u.test(s)) || typeof stdin!=='string'||/[\uD800-\uDFFF]/u.test(stdin) || encoder.encode(stdin).length>maxInputBytes || !Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1||options.timeoutMs>2_147_483_647) throw new Error('Invalid terminal command input');
    // Bound the command itself independently from the raw stdin (including quoting expansion).
    const marker='__TOOLKIT_COMMAND_'+crypto.randomUUID().replace(/-/g,'');
    // The native PTY receives a single command line, even for arguments containing line breaks.
    // Decode argv as data; the dot sentinel preserves trailing newlines in command substitution.
    const bootstrap='body=$(printf "%s" "$1" | base64 -d) || exit 125; shift; remaining=$#; while [ "$remaining" -gt 0 ]; do item=$(printf "%s" "$1" | base64 -d && printf .) || exit 125; shift; set -- "$@" "${item%.}"; remaining=$((remaining-1)); done; exec sh -c "$body" sh "$@"';
    const command=['sh','-c',bootstrap,'sh',encodeBase64Utf8(script),...[marker,String(maxOutputBytes),encodeBase64Utf8(stdin),...argv].map(encodeBase64Utf8)];
    const size=command.reduce((total,s)=>total+encoder.encode(s).length+3+3*(s.match(/'/g)?.length??0),0);
    if(size>48_000) throw new Error('Terminal command size limit exceeded');
    const output=await runTerminalCommand(client,server,command,{timeoutMs:options.timeoutMs,cleanupMs,maxOutputChars: Math.ceil(maxOutputBytes*3)+size*2+16_384});
    let begun=false;let ended=false;let status:number|undefined;let expectedOut=0;let expectedErr=0;
    const stdout:string[]=[];const stderr:string[]=[];let encodedSize=0;let readingErr=false;
    for(const raw of output.split('\n')) {
      const line=raw.replace(/\r$/,'');
      if(!line.startsWith(marker+':'))continue;
      const rest=line.slice(marker.length+1);
      if(rest==='B'&&!begun&&!ended){begun=true;continue;}
      if(!begun||ended)throw new Error('Unexpected terminal command frame');
      if(rest.startsWith('out:')||rest.startsWith('err:')){
        const isErr=rest.startsWith('err:');const part=rest.slice(4);
        if(!part||part.length>76||! /^[A-Za-z0-9+/]+={0,2}$/.test(part)||part.length%4!==0||(!isErr&&readingErr))throw new Error('Invalid terminal command frame');
        readingErr ||= isErr;encodedSize+=part.length;
        if(encodedSize>Math.ceil(maxOutputBytes/3)*4+8)throw new Error('Terminal output limit exceeded');
        (isErr?stderr:stdout).push(part);continue;
      }
      const match=/^C:(\d{1,3}):(\d{1,7}):(\d{1,7})$/.exec(rest);
      if(!match)throw new Error('Invalid terminal command status');
      status=Number(match[1]);expectedOut=Number(match[2]);expectedErr=Number(match[3]);ended=true;
      if(status>255||expectedOut+expectedErr>maxOutputBytes)throw new Error('Invalid terminal command output size');
    }
    if(!begun||!ended||status===undefined)throw new Error('Incomplete terminal command result');
    const decode=(parts:string[],expected:number)=>{
      try{const encoded=parts.join('');const bytes=atob(encoded);if(bytes.length!==expected||btoa(bytes)!==encoded)throw new Error('Size or encoding mismatch');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(bytes,c=>c.charCodeAt(0)));}
      catch{throw new Error('Invalid terminal command output encoding');}
    };
    return {code:status,stdout:decode(stdout,expectedOut),stderr:decode(stderr,expectedErr)};
  };
}
