export type ExpectedCall = { method: 'read'|'write'|'execute'; type: string; params: unknown; response: unknown } | { method: 'read'|'write'|'execute'; type: string; params: unknown; rejection: unknown };
/** Ordered native-client fixture. No network, credentials, or hidden default responses. */
export function mockKomodo(expected: readonly ExpectedCall[]) {
  const pending = [...expected];
  function equal(a: unknown,b: unknown): boolean {
    if (Object.is(a,b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    if(Array.isArray(a)&&Array.isArray(b)&&a.length!==b.length)return false;
    const ak = Object.keys(a); const bk = Object.keys(b);
    return ak.length === bk.length && ak.every(k => Object.hasOwn(b,k) && equal((a as Record<string,unknown>)[k],(b as Record<string,unknown>)[k]));
  }
  async function call(method: ExpectedCall['method'],type: string,params: unknown): Promise<unknown> {
    const next = pending[0];
    if (!next || next.method !== method || next.type !== type || !equal(next.params,params)) throw new Error('Unexpected Komodo mock call');
    pending.shift();
    if ('rejection' in next) throw next.rejection;
    return structuredClone(next.response);
  }
  return {read:(type:string,params:unknown)=>call('read',type,params),write:(type:string,params:unknown)=>call('write',type,params),execute:(type:string,params:unknown)=>call('execute',type,params),assertDone(){if(pending.length)throw new Error(`${pending.length} unconsumed expected calls`);}};
}
export type ExpectedCommand={executable:string;args:readonly string[];options:{timeoutMs:number;stdin?:string};result:{code:number;stdout:string;stderr:string}};
export function mockCommands(expected:readonly ExpectedCommand[]){
  const pending=[...expected];
  return {async run(executable:string,args:readonly string[],options:{timeoutMs:number;stdin?:string}){const next=pending[0];if(!next||executable!==next.executable||args.length!==next.args.length||args.some((a,i)=>a!==next.args[i])||options.timeoutMs!==next.options.timeoutMs||options.stdin!==next.options.stdin)throw new Error('Unexpected host command');pending.shift();return structuredClone(next.result);},assertDone(){if(pending.length)throw new Error(`${pending.length} unconsumed commands`);}};
}

/** Ordered prompt fixture using plain data replies, including cancellation. */
export function mockPrompts(expected:readonly {key:string;reply:{kind:'value';value:unknown}|{kind:'default'|'skip'|'cancel'}}[],confirmation?:boolean){
  const pending=[...expected];return {async prompt(request:{field:{key:string}}){const step=pending[0];if(!step||step.key!==request.field.key)throw new Error('Unexpected configuration prompt');pending.shift();return structuredClone(step.reply);},async confirm(){if(confirmation===undefined)throw new Error('Unexpected confirmation');return confirmation;},assertDone(){if(pending.length)throw new Error(`${pending.length} unconsumed prompts`);}};
}

/** Scripted native terminal fixture for one operation's terminal. No real terminal or server is contacted. */
export type TerminalStep={command:(command:string)=>boolean;lines?:readonly string[];exitCode?:string;rejection?:unknown};
export function mockTerminal(server:string,steps:readonly TerminalStep[],cleanup:{response:unknown}|{rejection:unknown}={response:{}}){
  const pending=[...steps];let terminal:string|undefined;let deleted=false;
  return {async execute_server_terminal(params:{server:string;terminal:string;command:string;init:{command:string;recreate:'Never'}},callbacks:{onLine:(line:string)=>void;onFinish:(code:string)=>void}){
    const step=pending[0];if(deleted||!step||params.server!==server||!params.terminal||!['sh',"sh -c 'stty -icanon -echo min 1 time 0 || exit 125; exec sh'"].includes(params.init.command)||params.init.recreate!=='Never'||(terminal!==undefined&&params.terminal!==terminal)||!step.command(params.command))throw new Error('Unexpected terminal call');
    terminal=params.terminal;pending.shift();
    for(const line of step.lines??[])callbacks.onLine(line);
    if(step.exitCode!==undefined)callbacks.onFinish(step.exitCode);
    if('rejection' in step)throw step.rejection;
  },async write(type:'DeleteTerminal',params:{target:{type:'Server';params:{server:string}};terminal:string}){
    if(type!=='DeleteTerminal'||deleted||terminal===undefined||params.terminal!==terminal||params.target.type!=='Server'||params.target.params.server!==server)throw new Error('Unexpected terminal cleanup');
    deleted=true;if('rejection' in cleanup)throw cleanup.rejection;return structuredClone(cleanup.response);
  },assertDone(){if(pending.length||terminal===undefined||!deleted)throw new Error('Unconsumed terminal fixture or missing cleanup');}};
}
