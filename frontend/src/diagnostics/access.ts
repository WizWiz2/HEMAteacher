// Browser-only capability. No key in URLs, browser storage, traces or source.
const fingerprint = "203d79777688cf397a3d5a2e9500b21dfaa6c57e52120bf00fb44e5bcb00c957";

export async function validKey(file: Blob) {
  if (!globalThis.crypto?.subtle || file.size>128 || file.size<72) return false;
  const key=(await file.text()).trim();
  if (!/^hema-v1-[a-f0-9]{64}$/.test(key)) return false;
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")===fingerprint;
}
