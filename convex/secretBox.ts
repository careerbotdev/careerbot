// Encrypts workspace secrets (like a bring-your-own API key) at rest, and makes keyed one-way digests (digest).
// MASTER_KEY_V1 is 32 random bytes, hex encoded, kept in Sigillo and copied to Convex.
const VERSION = "v1";

function masterBytes() {
  const hex = process.env.MASTER_KEY_V1;
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("MASTER_KEY_V1 is missing or malformed.");
  return new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
}

async function masterKey() {
  return crypto.subtle.importKey("raw", masterBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function hmac(key: Uint8Array<ArrayBuffer>, text: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text)));
}

export const base64url = (bytes: Uint8Array) => toB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// OAuth PKCE S256 uses unpadded base64url, not hex.
export async function sha256(text: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

// A text's HMAC-SHA-256 in hex, under a key derived from the master key for one purpose (so it's never the key that
// seals secrets). Without the master key nobody can guess texts against it, as they could against a plain hash.
export async function digest(purpose: string, text: string): Promise<string> {
  const mac = await hmac(await hmac(masterBytes(), `careerbot digest ${purpose}`), text);
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

// For fixed-length MACs, inspect every character, not just up to the first difference.
export function sameSignature(expected: string, supplied: string) {
  if (supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return diff === 0;
}

// Keep the argument list below the engine's stack limit, including for imported credentials.
function toB64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function seal(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await masterKey(), new TextEncoder().encode(plain));
  return `${VERSION}.${toB64(iv)}.${toB64(new Uint8Array(data))}`;
}

export async function open(sealed: string): Promise<string> {
  const [version, iv, data, extra] = sealed.split(".");
  if (version !== VERSION || !iv || !data || extra !== undefined) throw new Error("Unreadable secret.");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await masterKey(), fromB64(data));
  return new TextDecoder().decode(plain);
}
