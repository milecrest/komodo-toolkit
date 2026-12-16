/** POSIX shell single-argument quoting. Never use for executable shell fragments. */
export function shellQuote(value: string): string {
  if (value.includes('\0')) throw new Error('Shell argument contains NUL');
  return "'" + value.replace(/'/g, "'\\''") + "'";
}
export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
export function decodeBase64Utf8(value: string): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(value), c => c.charCodeAt(0)));
}
export async function sha256HexUtf8(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}
/** Best effort only; never pass known sensitive data to logs. Supply literal secrets if needed. */
export function redact(text: string, secrets: readonly string[] = []): string {
  for (const secret of [...secrets].filter(Boolean).sort((a,b) => b.length-a.length)) text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\/\/[^/\s@]+:[^@/\s]+@/g, '//[REDACTED]@');
}
export class TimeoutError extends Error {
  constructor() { super('Operation timed out; underlying work may still be running'); this.name = 'TimeoutError'; }
}
/** Bounds the caller's wait, not the underlying operation. */
export async function within<T>(operation: () => Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0 || ms > 2_147_483_647) throw new Error('Invalid timeout');
  if (signal?.aborted) throw new Error('Operation cancelled');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError()), ms);
      cancel = () => reject(new Error('Operation cancelled; underlying work may still be running'));
      signal?.addEventListener('abort', cancel, { once: true });
    });
    return await Promise.race([limit, Promise.resolve().then(()=>{if(signal?.aborted)throw new Error('Operation cancelled');return operation();})]);
  } finally {
    clearTimeout(timer);
    if (cancel) signal?.removeEventListener('abort', cancel);
  }
}
export function assertAllowedArgs(args: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error('Unexpected Action argument');
}

/** Poll an explicitly supplied readiness probe for one operation; not a health monitor.
 * The probe receives its remaining budget. Errors propagate; false alone is retried. */
export async function waitForReadiness(probe:(remainingMs:number)=>Promise<boolean>,timeoutMs:number,intervalMs:number,signal?:AbortSignal):Promise<void>{
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2_147_483_647||!Number.isSafeInteger(intervalMs)||intervalMs<1||intervalMs>2_147_483_647)throw new Error('Invalid readiness budget');
  const deadline=performance.now()+timeoutMs;
  await within(async()=>{
    for(;;){
      const remaining=Math.ceil(deadline-performance.now());
      if(remaining<=0||signal?.aborted)throw new Error('Readiness wait cancelled or timed out');
      const result=await within(()=>probe(remaining),remaining,signal);
      if(result===true)return;
      if(result!==false)throw new Error('Invalid readiness result');
      const delay=Math.ceil(Math.min(intervalMs,deadline-performance.now()));
      if(delay<=0)throw new TimeoutError();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await within(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);}),remaining,signal); }
      finally { clearTimeout(timer); }
    }
  },timeoutMs,signal);
}

/** Opt-in enhanced best-effort sanitization. No logging or credential storage. */
export function redactDiagnostic(text:string,secrets:readonly string[]=[]):string{
  return redact(text,secrets)
    // Preserve the full unquoted non-whitespace value for legacy suffix assignments,
    // including punctuation (which can be part of a credential). Quoted values
    // are handled by the multiline/structured patterns below instead.
    .replace(/((?:token|password|secret|encryption[_-]?key)=)(?!["']|\[REDACTED\])[^\s]+/gi,'$1[REDACTED]')
    // Unexpected Git remote diagnostics can contain scheme-less user:password@host.
    // Restrict the match to a standalone value or a remote diagnostic assignment.
    .replace(/(\b(?:have|remote)[ \t]*=[ \t]*")[^@/\s:"]+:[^@/\s"]+@/gi,'$1[REDACTED]@')
    .replace(/(\b(?:have|remote)[ \t]*=[ \t]*')[^@/\s:']+:[^@/\s']+@/gi,'$1[REDACTED]@')
    .replace(/(\b(?:have|remote)[ \t]*=[ \t]*["']?)[^@/\s:"']+:[^@/\s"']+@/gi,'$1[REDACTED]@')
    .replace(/(^[ \t]*)[^@/\s:"']+:[^@/\s"']+@(?=[A-Za-z0-9.\-]+(?=[:/"'\s]|$))/gm,'$1[REDACTED]@')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,'[REDACTED PRIVATE KEY]')
    .replace(/((?:password|passwd|passphrase|api[_-]?key|encryption[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)["']?[ \t]*:[ \t]*[|>](?:[1-9][-+]?|[-+][1-9]?)?[ \t]*\r?\n)(?:[ \t][^\r\n]*(?:\r?\n|$)|\r?\n)*/gi,'$1[REDACTED]\n')
    .replace(/(^|\n)([ \t]*(?:export[ \t]+)?[A-Za-z0-9_.-]*(?:password|passwd|passphrase|api[_-]?key|encryption[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)[ \t]*=[ \t]*)(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:[^'])*(?:'|$))/gi,'$1$2[REDACTED]')
    .replace(/(^|\n)([ \t]*(?:export[ \t]+)?[A-Za-z0-9_.-]*(?:password|passwd|passphrase|api[_-]?key|encryption[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)[ \t]*=[ \t]*)[^\r\n]*/gi,'$1$2[REDACTED]')
    .replace(/(["']?authorization["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\])*"|'(?:''|\\.|[^'\\])*'|[^\r\n]+)/gi,'$1[REDACTED]')
    .replace(/(\b[A-Za-z0-9_.-]*(?:password|passwd|passphrase|api[_-]?key|encryption[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\])*"|'(?:''|\\.|[^'\\])*'|["'][^\r\n]*|[^\r\n,;}]+)/gi,'$1[REDACTED]');
}
/** Sanitize accepted diagnostic data before display truncation. */
export function diagnosticText(text:string,maxChars:number,secrets:readonly string[]=[]):string{
  if(typeof text!=='string'||!Number.isSafeInteger(maxChars)||maxChars<1||maxChars>65536)throw new Error('Invalid diagnostic request');
  return redactDiagnostic(text,secrets).slice(0,maxChars);
}
export function formatProgress(operation:string,status:string,elapsedMs:number):string{
  if(!Number.isFinite(elapsedMs)||elapsedMs<0)throw new Error('Invalid elapsed time');return diagnosticText(`${operation}: ${status} (${Math.floor(elapsedMs)} ms)`,2048);
}

/** Check one caller-defined exclusive ownership namespace on already resolved tag names.
 * No catalog lookup, global convention, authorization or resource mutation. Duplicate
 * occurrences count separately. Callers retain the responsibility for tag resolution. */
export function checkExclusiveTagPrefix(tags:readonly string[],prefix:string,expected:string):{status:'match'|'missing-or-multiple'|'foreign';matchingTags:string[]}{
  const valid=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.trim()===s&&!/[\x00-\x1f\x7f]/.test(s);
  if(!valid(prefix)||!valid(expected)||!expected.startsWith(prefix)||expected===prefix||!Array.isArray(tags))throw new Error('Invalid exclusive tag expectation');
  const matchingTags:string[]=[];
  for(let i=0;i<tags.length;i++){const d=Object.getOwnPropertyDescriptor(tags,String(i));if(!d||!('value' in d)||!valid(d.value))throw new Error('Invalid resolved tag');if(d.value.startsWith(prefix))matchingTags.push(d.value);}
  return {status:matchingTags.length!==1?'missing-or-multiple':matchingTags[0]===expected?'match':'foreign',matchingTags};
}
