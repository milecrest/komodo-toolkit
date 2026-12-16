import {collectConfiguration,terminalFormIO,type ConfigSchema,type CustomValidators} from './schema.js';
import type {Json} from './config.js';
import { shellQuote, within, redact, decodeBase64Utf8, encodeBase64Utf8 } from './action.js';
/** Narrow adapter for native execute_server_terminal and DeleteTerminal. No secret entry. */
export interface TerminalClient {
  execute_server_terminal(params:{server:string;terminal:string;command:string;init:{command:string}},callbacks:{onLine:(line:string)=>void;onFinish:(code:string)=>void}):Promise<unknown>;
  write(type:'DeleteTerminal',params:{target:{type:'Server';params:{server:string}};terminal:string}):Promise<unknown>;
}
// Periphery adds its own single physical line wrapper to every command. Linux canonical
// PTY input is limited to 4095 bytes. Keep short commands well below that limit; use
// noncanonical input for larger commands, on a fresh noninteractive terminal only.
const canonicalCommandBudget=3800;
const longCommandShell="sh -c 'stty -icanon -echo min 1 time 0 || exit 125; exec sh'";
const utf8Size=(text:string)=>new TextEncoder().encode(text).length;
/** Run a noninteractive argv command in a randomly named, caller-authorized terminal.
 * Long commands require POSIX stty. For arbitrary public stdout use terminalCommandRunner:
 * raw commands must not emit Komodo's reserved framing markers. Native behavior needs live verification. */
export async function runTerminalCommand(client:TerminalClient,server:string,argv:readonly string[],options:{timeoutMs:number;cleanupMs:number;maxOutputChars:number;signal?:AbortSignal;secrets?:readonly string[]}):Promise<string>{
  if(typeof server!=='string'||!server.trim()||/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(server)||!Array.isArray(argv)||!argv.length||!argv[0]||[...argv].some(a=>typeof a!=='string'||/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(a))||!Number.isSafeInteger(options.maxOutputChars)||options.maxOutputChars<1||[options.timeoutMs,options.cleanupMs].some(n=>!Number.isSafeInteger(n)||n<=0||n>2_147_483_647)||options.signal?.aborted)throw new Error('Invalid terminal request');
  options={...options,...(options.secrets===undefined?{}:{secrets:[...options.secrets]})};
  const terminal='toolkit-'+crypto.randomUUID();const command='( '+argv.map(shellQuote).join(' ')+' </dev/null )';
  const shell=utf8Size(command)>canonicalCommandBudget?longCommandShell:'sh';
  // Native InitTerminal.recreate is an enum. Keep the adapter structurally compatible
  // with native clients without importing their enum; the wire value stays unchanged.
  const init={command:shell,recreate:'Never' as const};
  let active=true;let overflow=false;let output='';let code:string|undefined;let duplicateFinish=false;let failed=false;
  try{
    await within(()=>client.execute_server_terminal({server,terminal,command,init},{onLine(line){if(!active||overflow)return;if(code!==undefined||typeof line!=='string'||output.length+line.length+1>options.maxOutputChars){overflow=true;return;}output+=line+'\n';},onFinish(value){if(!active)return;if(code!==undefined||typeof value!=='string')duplicateFinish=true;code=value;}}),options.timeoutMs,options.signal);
    if(code!=='0'||duplicateFinish||overflow)failed=true;
  }catch{failed=true;}finally{active=false;}
  // Only delete the unique name allocated for this call. A timed-out request may still be active.
  try{const result=await within(()=>client.write('DeleteTerminal',{target:{type:'Server',params:{server}},terminal}),options.cleanupMs);
    if(!result||typeof result!=='object'||Array.isArray(result)||('status' in result&&typeof result.status==='number'&&result.status>=400)||('result' in result&&!!(result.result as {error?:unknown}|null)?.error))throw new Error('Cleanup rejected');
  }catch{throw new Error(`${failed?'Terminal command failed or ended without confirmed success; ':''}Terminal cleanup unconfirmed (${terminal}); command outcome may be uncertain`);}
  if(failed)throw new Error('Terminal command failed, exceeded output budget, or ended without confirmed success');
  return redact(output,options.secrets);
}

/** Experimental native public-input form. The operator connects to the announced terminal in Komodo.
 * Requires POSIX sh, base64 and tr. No secret values: PTY echo and retained history are not confidential.
 * A timed-out native operation may continue; cleanup is attempted on this uniquely named terminal only.
 */
export async function collectTerminalConfiguration(client:TerminalClient,server:string,schema:ConfigSchema,existing:unknown,options:{timeoutMs:number;cleanupMs:number;maxOutputChars:number;maxInputChars:number;onTerminal:(name:string)=>void;signal?:AbortSignal;confirm?:boolean;validators?:CustomValidators}):Promise<Record<string,Json>|null>{
  if(typeof server!=='string'||!server.trim()||/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(server)||options.signal?.aborted||[options.timeoutMs,options.cleanupMs,options.maxOutputChars,options.maxInputChars].some(n=>!Number.isSafeInteger(n)||n<1||n>2_147_483_647))throw new Error('Invalid terminal form options');
  options={...options};
  const terminal='toolkit-'+crypto.randomUUID();const deadline=performance.now()+options.timeoutMs;let attempted=false;let closed=false;
  const ask=async(question:string):Promise<string>=>{
    if(closed||options.signal?.aborted||deadline<=performance.now())throw new Error('Terminal form cancelled or timed out');
    const marker='__TOOLKIT_'+crypto.randomUUID().replace(/-/g,'')+'__:';
    // The command is a child shell, not exec: the native terminal shell must survive to emit its own completion marker.
    // Native Periphery stops on a bare end sentinel; Core's TS client treats any
    // line beginning with its exit sentinel as completion. Protect display text and
    // prefix the normal PTY echo with a prompt, keeping the actual answer unchanged.
    const display=question.replace(/^__KOMODO_(?:EXIT_CODE|START_OF_OUTPUT__|END_OF_OUTPUT__)/gm,' $&');
    const script='command -v base64 >/dev/null && command -v tr >/dev/null || exit 1; printf "%s" "$1" | base64 -d || exit 1; printf "\\n> "; IFS= read -r answer || exit 1; encoded=$(printf "%s" "$answer" | base64) || exit 1; printf "\\n%s" "$2"; printf "%s" "$encoded" | tr -d "\\n"; printf "\\n"';
    const command=['sh','-c',script,'sh',encodeBase64Utf8(display),marker].map(shellQuote).join(' ');
    // Keep interactive input canonical so line editing works. Reject a question that
    // cannot safely fit in the PTY's single command line, before creating a terminal.
    if(utf8Size(command)>canonicalCommandBudget)throw new Error('Terminal question exceeds canonical input budget');
    let received:string|undefined;let code:string|undefined;let bad=false;let count=0;let active=true;
    attempted=true;
    const init={command:'sh',recreate:'Never' as const};
    try{await within(async()=>{try{await client.execute_server_terminal({server,terminal,command,init},{onLine(line){
      if(!active)return;if(code!==undefined||typeof line!=='string'){bad=true;return;}count+=line.length+1;if(count>options.maxOutputChars){bad=true;return;}
      const clean=line.replace(/\r$/,'');if(clean.startsWith(marker)){if(received!==undefined){bad=true;return;}received=clean.slice(marker.length);}
    },onFinish(value){if(!active)return;if(code!==undefined||typeof value!=='string')bad=true;code=value;}});}catch{throw new Error('Terminal form request failed; completion may be uncertain');}},Math.max(1,Math.ceil(deadline-performance.now())),options.signal);}finally{active=false;}
    if(bad||code!=='0'||received===undefined||received.length>Math.ceil(options.maxInputChars*4*4/3)+4)throw new Error('Terminal input not confirmed');
    let value:string;try{value=decodeBase64Utf8(received);}catch{throw new Error('Invalid terminal input encoding');}
    if(value.length>options.maxInputChars||utf8Size(value)>=4095||/[\x00-\x1f\x7f]/.test(value))throw new Error('Invalid or oversized terminal input');return value;
  };
  options.onTerminal(terminal);
  let formFailed=false;
  try{return await collectConfiguration(schema,existing,terminalFormIO(ask),{timeoutMs:options.timeoutMs,...(options.signal?{signal:options.signal}:{}),...(options.confirm===undefined?{}:{confirm:options.confirm}),...(options.validators===undefined?{}:{validators:options.validators})});}
  catch(error){formFailed=true;throw error;}
  finally{closed=true;if(attempted){try{const result=await within(()=>client.write('DeleteTerminal',{target:{type:'Server',params:{server}},terminal}),options.cleanupMs);
    if(!result||typeof result!=='object'||Array.isArray(result)||('status' in result&&typeof result.status==='number'&&result.status>=400)||('result' in result&&!!(result.result as {error?:unknown}|null)?.error))throw new Error('Cleanup rejected');
  }catch{throw new Error(`${formFailed?'Terminal form failed or ended without confirmed success; ':''}Terminal cleanup unconfirmed (${terminal}); form outcome may be uncertain`);}}}
}
