import {command,runUtility,type CommandRunner} from './host.js';
import {parseStrictJson} from './json.js';
import type {Json} from './config.js';
import {dataObject,onlyKeys,validateConfiguration,type ConfigSchema,type CustomValidators} from './schema.js';
import {tomlString} from './resources.js';
// Uses the approved existing Python utility tools, not a new YAML or TOML implementation.
// Narrow data-only YAML: no aliases, anchors, arbitrary tags, merge keys, or duplicate keys.
const parser=String.raw`import sys,json,tomllib
kind=sys.argv[1]
raw=sys.stdin.read(1048577)
if len(raw)>1048576: raise ValueError('input limit')
if kind=='toml':
    value=tomllib.loads(raw)
elif kind=='yaml':
    import yaml
    from yaml.tokens import AliasToken,AnchorToken,TagToken
    if any(isinstance(t,(AliasToken,AnchorToken,TagToken)) for t in yaml.scan(raw)):
        raise ValueError('unsupported YAML construct')
    class Loader(yaml.SafeLoader): pass
    def mapping(loader,node):
        out={}
        for kn,vn in node.value:
            k=loader.construct_object(kn,deep=True)
            if not isinstance(k,str) or k in out: raise ValueError('invalid or duplicate key')
            out[k]=loader.construct_object(vn,deep=True)
        return out
    Loader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,mapping)
    value=yaml.load(raw,Loader=Loader)
else: raise ValueError('format')
# JSON cannot preserve datetime, binary, set or other non-JSON objects.
print(json.dumps(value,allow_nan=False,ensure_ascii=True,separators=(',',':')))
`;
/** Explicit local Python or immutable utility-image execution. Output is JSON-compatible data only. */
export async function parseStructuredConfig(format:'yaml'|'toml',text:string,runner:CommandRunner,timeoutMs:number,image?:string):Promise<Json>{
  if(!['yaml','toml'].includes(format)||typeof text!=='string'||text.length>1_048_576)throw new Error('Invalid structured configuration request');
  const argv=['python3','-c',parser,format];
  const output=image===undefined?await command(runner,argv[0]!,argv.slice(1),timeoutMs,text):await runUtility(runner,image,argv,timeoutMs,text);
  return parseStrictJson(output);
}

/** Format a proposed flat scalar configuration in YAML or TOML. Comments/formatting are not preserved.
 * Existing source must parse successfully; all fields use the same schema as generation/forms.
 * Uses PyYAML for YAML; TOML supports only the scalar values declared by ConfigSchema.
 */
export async function formatStructuredConfigurationFile(format:'yaml'|'toml',schema:ConfigSchema,existing:string,proposed:unknown,runner:CommandRunner,timeoutMs:number,image?:string,validators?:CustomValidators):Promise<string>{
  const original=dataObject(await parseStructuredConfig(format,existing,runner,timeoutMs,image));
  onlyKeys(original,schema.fields.map(f=>f.key));
  const values=validateConfiguration(schema,proposed,validators);
  let text:string;
  if(format==='toml'){
    text=Object.entries(values).map(([k,v])=>{
      if(typeof v==='string')return `${tomlString(k)} = ${tomlString(v)}`;
      if(typeof v==='number'&&Number.isFinite(v))return `${tomlString(k)} = ${Object.is(v,-0)?'-0.0':Number.isInteger(v)&&!Number.isSafeInteger(v)?v.toExponential():String(v)}`;
      if(typeof v==='boolean')return `${tomlString(k)} = ${String(v)}`;
      throw new Error('Unsupported TOML configuration scalar');
    }).join('\n');
    if(text)text+='\n';
  }else{
    const args=['python3','-c','import sys,json,yaml; print(yaml.safe_dump(json.load(sys.stdin),sort_keys=False,allow_unicode=True),end="")'];
    text=image===undefined?await command(runner,args[0]!,args.slice(1),timeoutMs,JSON.stringify(values)):await runUtility(runner,image,args,timeoutMs,JSON.stringify(values));
  }
  // Check the actual serialized data with the same strict parser before returning it.
  const roundTrip=dataObject(await parseStructuredConfig(format,text,runner,timeoutMs,image));
  if(Object.keys(roundTrip).length!==Object.keys(values).length||Object.entries(values).some(([key,value])=>!Object.hasOwn(roundTrip,key)||!Object.is(roundTrip[key],value)))throw new Error('Configuration serialization changed values');
  return text;
}
