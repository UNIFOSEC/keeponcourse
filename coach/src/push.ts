/**
 * Web Push, with only the runtime's own cryptography: encrypts a message for
 * one browser (RFC 8291, aes128gcm) and signs the request so the browser's
 * push service knows who's sending (VAPID, RFC 8292).
 *
 * VAPID_KEYS is a secret: a P-256 private key as a JWK, created and stored by
 * `npm run push-keys`. The public half is part of it, and is what browsers
 * subscribe with (GET /push/key), so there's nothing else to configure.
 */

export interface PushTarget {
  endpoint: string;
  /** The browser's public key and shared secret, base64url */
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  /** Uncompressed public key, base64url: the app's applicationServerKey */
  publicKey: string;
  signingKey: CryptoKey;
}

const text = (value: string) => new TextEncoder().encode(value);

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(value: string): Uint8Array {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const COORDINATE = /^[A-Za-z0-9_-]{43}$/;

/** Reads the VAPID_KEYS secret; null when it's missing or not a P-256 private key. */
export async function loadVapidKeys(secret: string | undefined): Promise<VapidKeys | null> {
  if (!secret) return null;
  try {
    const { x, y, d } = JSON.parse(secret) as { x: string; y: string; d: string };
    if (![x, y, d].every((part) => COORDINATE.test(part))) throw new Error("not a P-256 key");
    const signingKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    return { publicKey: toBase64Url(concat(new Uint8Array([4]), fromBase64Url(x), fromBase64Url(y))), signingKey };
  } catch {
    // Never log the value itself
    console.error("VAPID_KEYS isn't a valid key. Create it with: npm run push-keys");
    return null;
  }
}

/** The Authorization header for one push service (valid 12 hours). */
export async function vapidHeader(keys: VapidKeys, endpoint: string, subject: string, now = Date.now()): Promise<string> {
  const part = (value: unknown) => toBase64Url(text(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: subject })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.signingKey, text(unsigned));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** Encrypts a message so only that browser can read it. `fixed` is for checking against the RFC's example. */
export async function encryptPush(target: PushTarget, message: string, fixed?: { salt: Uint8Array; keys: CryptoKeyPair }): Promise<Uint8Array> {
  const browserKey = fromBase64Url(target.p256dh);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const keys = fixed?.keys ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const ourKey = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const imported = await crypto.subtle.importKey("raw", browserKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // Workers' types call this field $public; the runtime (and the standard) use "public"
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: imported } as unknown as SubtleCryptoDeriveKeyAlgorithm, keys.privateKey, 256));

  const secret = await hkdf(fromBase64Url(target.auth), shared, concat(text("WebPush: info\0"), browserKey, ourKey), 32);
  const contentKey = await hkdf(salt, secret, text("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, secret, text("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  // One record: the message, then 2 = "last record"
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(text(message), new Uint8Array([2]))));
  // Header: salt, record size (4096), key length, our public key
  return concat(salt, new Uint8Array([0, 0, 16, 0, ourKey.length]), ourKey, sealed);
}

/** The push services browsers use; nothing is ever sent anywhere else (the database checks too). */
export function isPushService(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && /(^|\.)(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(url.hostname);
  } catch {
    return false;
  }
}

/** sent; gone = the browser unsubscribed, forget it; retry = try again shortly; failed = trying again won't help */
export type PushResult = "sent" | "gone" | "retry" | "failed";

export async function sendPush(keys: VapidKeys, target: PushTarget, message: unknown, options: { subject: string; ttlSeconds: number }): Promise<PushResult> {
  if (!isPushService(target.endpoint)) return "gone";
  try {
    const response = await fetch(target.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidHeader(keys, target.endpoint, options.subject),
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        TTL: String(Math.max(0, Math.round(options.ttlSeconds))),
        Urgency: "high",
      },
      body: await encryptPush(target, JSON.stringify(message)),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return "sent";
    if (response.status === 404 || response.status === 410) return "gone";
    // The endpoint is secret, so logs only name the service
    console.error("Push failed:", new URL(target.endpoint).hostname, response.status, (await response.text().catch(() => "")).slice(0, 200));
    return response.status === 429 || response.status >= 500 ? "retry" : "failed";
  } catch (error) {
    console.error("Push failed:", new URL(target.endpoint).hostname, error instanceof Error ? error.name : "error");
    return "retry";
  }
}
