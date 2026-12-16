/** Shared exact Git blob hashing for local and remote approved file reads. */
export async function gitBlobHash(bytes:Uint8Array,algorithm:'SHA-1'|'SHA-256'):Promise<string>{
  const header=new TextEncoder().encode(`blob ${bytes.length}\0`);const input=new Uint8Array(header.length+bytes.length);input.set(header);input.set(bytes,header.length);
  return Array.from(new Uint8Array(await crypto.subtle.digest(algorithm,input)),b=>b.toString(16).padStart(2,'0')).join('');
}
