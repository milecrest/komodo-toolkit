// Build-time Node-only entry point. Never imported by the Action SDK barrel.
import { lstat, realpath, open, link, rename, unlink } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { relativePath } from './manifest.js';
/** Write one requested artifact atomically; existing parent directories must be trusted and exclusive to the caller.
 * @param {string} root canonical absolute repository directory
 * @param {string} path relative output path
 * @param {string} contents
 * @param {{replace?:boolean}} [options]
 */
export async function writeArtifact(root,path,contents,options={}){
  relativePath(path);
  if(!options || typeof options!=='object'||![null,Object.prototype].includes(Object.getPrototypeOf(options)))throw new Error('Invalid artifact replace option');
  const replacement=Object.getOwnPropertyDescriptor(options,'replace');
  if(replacement&&(!('value' in replacement)||(replacement.value!==undefined&&typeof replacement.value!=='boolean')))throw new Error('Invalid artifact replace option');
  const replace=replacement?.value===true;
  if(typeof contents!=='string'||!root.startsWith('/')||resolve(root)!==root||await realpath(root)!==root||!(await lstat(root)).isDirectory())throw new Error('Invalid artifact root');
  const target=join(root,path); const parent=dirname(target);
  if(await realpath(parent)!==parent||!(await lstat(parent)).isDirectory())throw new Error('Unsafe artifact parent');
  try {const st=await lstat(target);if(!replace||!st.isFile()||st.isSymbolicLink())throw new Error('Artifact collision');}catch(e){if(e?.code!=='ENOENT')throw e;}
  const temp=join(parent,'.toolkit-'+randomUUID());let owned=false;
  try{
    const f=await open(temp,'wx',0o600);owned=true;
    try{await f.writeFile(contents,'utf8');await f.sync();}finally{await f.close();}
    if(replace){await rename(temp,target);owned=false;}else await link(temp,target);
  }finally{if(owned)await unlink(temp);}
}

/** Read a regular file from an already trusted canonical snapshot. Caller owns parent-directory trust.
 * @param {string} root canonical absolute repository directory
 * @param {string} path relative input path
 * @param {number} [maxBytes]
 */
export async function readTrustedArtifact(root,path,maxBytes=1_048_576){
  relativePath(path);
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>16_777_216||!root.startsWith('/')||resolve(root)!==root||await realpath(root)!==root||!(await lstat(root)).isDirectory())throw new Error('Invalid artifact read request');
  const file=join(root,path);
  if(await realpath(file)!==file||!(await lstat(file)).isFile())throw new Error('Unsafe artifact input');
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const info=await handle.stat();if(!info.isFile()||info.size>maxBytes)throw new Error('Invalid or oversized artifact input');
    const bytes=Buffer.alloc(maxBytes+1);let size=0;
    while(size<bytes.length){const {bytesRead}=await handle.read(bytes,size,bytes.length-size,null);if(!bytesRead)break;size+=bytesRead;}
    if(size>maxBytes)throw new Error('Oversized artifact input');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,size));
  }finally{await handle.close();}
}
