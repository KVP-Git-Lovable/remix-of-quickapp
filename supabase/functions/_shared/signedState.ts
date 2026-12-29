// A value that goes to another website and comes back, for example the state of
// a sign-in at Meta. The signature shows that it was made here, and when.

const MAX_AGE_MS = 60 * 60 * 1000;

async function signature(text: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signState(uid: string, secret: string, now = Date.now()): Promise<string> {
  const text = `${uid}.${now}`;
  return `${text}.${await signature(text, secret)}`;
}

/** The person the state was made for, or null when it was not made here or is older than an hour. */
export async function readState(state: string, secret: string, now = Date.now()): Promise<string | null> {
  const [uid, time, given, ...rest] = state.split(".");
  if (!uid || !time || !given || rest.length > 0) return null;
  const expected = await signature(`${uid}.${time}`, secret);
  let different = expected.length ^ given.length;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  const age = now - Number(time);
  return different === 0 && age >= 0 && age <= MAX_AGE_MS ? uid : null;
}
