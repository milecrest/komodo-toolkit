import type { Json } from './config.js';
/** Native JSON syntax validation plus a bounded token pass to reject duplicate decoded keys and non-finite numbers. */
export function parseStrictJson(text:string):Json {
  if(typeof text!=='string'||text.length>1_048_576)throw new Error('JSON input exceeds limit');
  let parsed:Json;
  try{parsed=JSON.parse(text);}catch{throw new Error('Invalid JSON');}
  const tokens=/"(?:[^"\\]|\\.)*"|[{}\[\],:]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gy;
  let index=0;
  function next():string{
    while(index<text.length&&/[ \r\n\t]/.test(text[index]!))index++;
    tokens.lastIndex=index;const m=tokens.exec(text);if(!m)throw new Error('Invalid JSON token');index=tokens.lastIndex;return m[0];
  }
  function walk(token:string,depth:number):void{
    if(depth>64)throw new Error('JSON nesting limit exceeded');
    if(token==='{'){
      const seen=new Set<string>();let key=next();if(key==='}')return;
      for(;;){const decoded:string=JSON.parse(key);if(seen.has(decoded))throw new Error('Duplicate JSON key');seen.add(decoded);next();walk(next(),depth+1);if(next()==='}')return;key=next();}
    }else if(token==='['){let v=next();if(v===']')return;for(;;){walk(v,depth+1);if(next()===']')return;v=next();}}
    else if(/^[-0-9]/.test(token)&&!Number.isFinite(Number(token)))throw new Error('Non-finite JSON number');
  }
  walk(next(),0);return parsed;
}
