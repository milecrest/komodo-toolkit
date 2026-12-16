import { relativePath } from './manifest.js';
/** Minimal structural contract for an already installed, caller-pinned esbuild build function. */
export type BundleBuild=(options:{entryPoints:string[];bundle:true;write:false;format:'esm';platform:'neutral';target:'es2022';metafile:true;legalComments:'inline';logLevel:'silent'})=>Promise<{outputFiles?:readonly {text:string}[];metafile?:{outputs:Record<string,{imports:readonly unknown[]}>};warnings?:readonly unknown[]}>;
/** Build trusted source only, using a pinned, consumer-installed bundler. No runtime dependency fetch. */
export async function bundleAction(entry:string,build:BundleBuild):Promise<string>{
  relativePath(entry);
  const result=await build({entryPoints:[entry],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',metafile:true,legalComments:'inline',logLevel:'silent'});
  const outputs=Object.values(result.metafile?.outputs??{});
  if(result.warnings?.length||result.outputFiles?.length!==1||outputs.length!==1||!Array.isArray(outputs[0]?.imports)||outputs[0].imports.length||!result.outputFiles[0]?.text.trim())throw new Error('Action must bundle into one file without unresolved imports or warnings');
  const source=result.outputFiles[0].text;
  // Core 2.3.4 inserts file_contents inside async function main(), not at module scope.
  // Parse only (never invoke) the trusted compiled output in that strict function context.
  // This rejects e.g. ESM exports even when esbuild reports no external imports.
  try { const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor; new AsyncFunction('"use strict";\n'+source); }
  catch { throw new Error('Action bundle is not valid inside the native async Action body'); }
  return source;
}
