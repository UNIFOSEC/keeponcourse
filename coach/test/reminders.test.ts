import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { encryptPush, fromBase64Url, isPushService, loadVapidKeys, toBase64Url, vapidHeader } from "../src/push";
import { runReminders } from "../src/reminders";
import { memoryKv } from "./memoryKv";

const P256 = { name: "ECDH", namedCurve: "P-256" };
// A throwaway key pair made for this run; real ones only ever exist as a Worker secret
const signing = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const { x, y, d } = (await crypto.subtle.exportKey("jwk", signing.privateKey)) as JsonWebKey;
const VAPID_KEYS = JSON.stringify({ x, y, d });
const JOB_KEY = "a".repeat(64);
const NOW = new Date("2026-12-16T00:50:00Z");

async function browser(id: string, host = "fcm.googleapis.com") {
  const keys = (await crypto.subtle.generateKey(P256, true, ["deriveBits"])) as CryptoKeyPair;
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { keys, target: { endpoint: `https://${host}/fcm/send/${id}`, p256dh: toBase64Url((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer), auth: toBase64Url(auth) } };
}

/** What the browser does with a push: RFC 8291 in reverse. */
async function decrypt(b: Awaited<ReturnType<typeof browser>>, body: Uint8Array): Promise<string> {
  const enc = new TextEncoder();
  const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
  const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), n * 8));
  const salt = body.slice(0, 16);
  const sender = body.slice(21, 21 + body[20]);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", sender, P256, false, []) } as never, b.keys.privateKey, 256));
  const ikm = await hkdf(fromBase64Url(b.target.auth), shared, join(enc.encode("WebPush: info\0"), fromBase64Url(b.target.p256dh), sender), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const iv = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, body.slice(21 + body[20])));
  expect(plain.at(-1)).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

const env = (overrides: Partial<Env> = {}): Env => ({
  ANTHROPIC_API_KEY: "x",
  ALLOWED_ORIGINS: "https://keeponcourse.com",
  SUPABASE_URL: "https://db.example",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  DIGEST_JOB_KEY: JOB_KEY,
  VAPID_KEYS,
  APP_URL: "https://keeponcourse.com",
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("push messages", () => {
  it("encrypts exactly like the example in RFC 8291", async () => {
    const b64 = fromBase64Url;
    const pub = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
    const raw = b64(pub);
    const jwk = { kty: "EC", crv: "P-256", x: toBase64Url(raw.slice(1, 33)), y: toBase64Url(raw.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" };
    const keys = {
      privateKey: await crypto.subtle.importKey("jwk", jwk, P256, false, ["deriveBits"]),
      publicKey: await crypto.subtle.importKey("raw", raw, P256, true, []),
    } as CryptoKeyPair;
    const body = await encryptPush(
      { endpoint: "", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      "When I grow up, I want to be a watermelon",
      { salt: b64("DGv6ra1nlYgDCS1FRnbzlw"), keys },
    );
    expect(toBase64Url(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("signs requests in a way push services can verify", async () => {
    const keys = (await loadVapidKeys(VAPID_KEYS))!;
    const header = await vapidHeader(keys, "https://web.push.apple.com/abc", "https://keeponcourse.com", NOW.getTime());
    const [, head, payload, signature, k] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(keys.publicKey);
    expect(fromBase64Url(k)).toHaveLength(65);
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    expect(claims).toEqual({ aud: "https://web.push.apple.com", exp: NOW.getTime() / 1000 + 43200, sub: "https://keeponcourse.com" });
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signing.publicKey, fromBase64Url(signature), new TextEncoder().encode(`${head}.${payload}`))).toBe(true);
  });

  it("refuses a broken key without printing it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loadVapidKeys('{"x":"secret-looking","y":"b","d":"c"}')).toBeNull();
    expect(await loadVapidKeys("nonsense-secret")).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-looking");
    expect(JSON.stringify(log.mock.calls)).not.toContain("nonsense-secret");
  });

  it("only talks to browsers' push services", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/a", "https://web.push.apple.com/a", "https://updates.push.services.mozilla.com/wpush/v2/a", "https://wns2-by3p.notify.windows.com/w/?token=a"]) expect(isPushService(ok), ok).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/a", "https://evil.example/fcm.googleapis.com", "https://xpush.apple.com/", "https://push.apple.com.evil.example/", "https://push.apple.com@evil.example/", "https://push.apple.com:8443/", "nope"]) expect(isPushService(bad), bad).toBe(false);
  });
});

describe("runReminders", () => {
  const reminder = (target: object, id: number) => ({ ...target, device_id: id, session_key: `7:2026-12-15:20:00:${id}`, starts_at: "2026-12-16T01:00:00+00:00", course_id: 7, course: "Piano", title: "Scales", module: 0, date: "2026-12-15", time: "20:00", minutes: 45 });

  function stub(due: unknown[], statusOf: (url: string) => number) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/rpc/claim_reminders")) return Response.json(due);
      if (url.endsWith("/rpc/claim_reminder_emails")) return Response.json([]);
      if (url.endsWith("/rpc/finish_reminders")) return new Response(null, { status: 204 });
      const status = statusOf(url);
      if (status === 0) throw new TypeError("network");
      return new Response(status === 201 ? null : "no", { status });
    });
    return calls;
  }

  it("does nothing until it's set up", async () => {
    const calls = stub([], () => 201);
    await runReminders(env({ VAPID_KEYS: undefined }), NOW);
    await runReminders(env({ DIGEST_JOB_KEY: undefined }), NOW);
    expect(calls).toHaveLength(0);
  });

  it("sends each browser an encrypted reminder that expires soon after the start", async () => {
    const b = await browser("one");
    const calls = stub([reminder(b.target, 1)], () => 201);
    expect(await runReminders(env(), NOW)).toEqual({ due: 1, sent: 1, gone: 0, retry: 0 });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ job_key: JOB_KEY, max_rows: 40 });
    const push = calls[1];
    expect(push.url).toBe(b.target.endpoint);
    const headers = push.init.headers as Record<string, string>;
    expect(headers).toMatchObject({ TTL: String(25 * 60), Urgency: "high", "Content-Encoding": "aes128gcm" });
    expect(JSON.parse(await decrypt(b, push.init.body as Uint8Array))).toEqual({ type: "session", course_id: 7, course: "Piano", title: "Scales", module: 0, date: "2026-12-15", time: "20:00", minutes: 45 });
    expect(calls).toHaveLength(2); // nothing to clean up
  });

  it("forgets browsers that unsubscribed, retries hiccups, and one failure doesn't stop the rest", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const status: Record<string, number> = { ok: 201, gone: 410, busy: 503, offline: 0, refused: 403 };
    const names = Object.keys(status);
    const targets = await Promise.all(names.map((n) => browser(n)));
    const due = [...targets.map((b, i) => reminder(b.target, i + 1)), reminder({ ...targets[0].target, p256dh: "broken" }, 6)];
    const calls = stub(due, (url) => status[url.split("/").at(-1)!]);
    expect(await runReminders(env(), NOW)).toMatchObject({ due: 6, sent: 1, gone: 1 });
    const finish = JSON.parse(String(calls.at(-1)!.init.body));
    expect(finish.gone).toEqual([2]);
    expect(finish.retry.map((r: { device_id: number }) => r.device_id)).toEqual(expect.arrayContaining([3, 4]));
    expect(finish.retry.map((r: { device_id: number }) => r.device_id)).not.toContain(5);
  });

  it("runs every 5 minutes, not with the weekly email", async () => {
    const calls = stub([], () => 201);
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    await worker.scheduled({ cron: "*/5 * * * *" } as ScheduledController, env({ RESEND_API_KEY: "re_test" }), ctx);
    await Promise.all(waits);
    expect(calls.map((c) => c.url.split("/").at(-1))).toEqual(expect.arrayContaining(["claim_reminders", "claim_reminder_emails"]));
    expect(calls.some((c) => c.url.endsWith("weekly_digest_due"))).toBe(false);
  });
});

describe("/push routes", () => {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}, e = env(), origin = "https://keeponcourse.com") =>
    worker.fetch(new Request(`https://coach.example${path}`, { ...init, headers: { Origin: origin, ...(init.headers as object) } }) as never, e, ctx);

  it("gives the app the public key, never the private one", async () => {
    const response = await call("/push/key");
    const body = await response.text();
    expect(JSON.parse(body).key).toBe((await loadVapidKeys(VAPID_KEYS))!.publicKey);
    expect(body).not.toContain(d);
    expect((await call("/push/key", {}, env({ VAPID_KEYS: undefined }))).status).toBe(503);
    expect((await call("/push/key", {}, env(), "https://evil.example")).status).toBe(403);
  });

  it("sends a test only to the caller's own browser, a few times a day", async () => {
    const b = await browser("mine");
    const sent: Uint8Array[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/rpc/my_push_device")) return Response.json(JSON.parse(String(init.body)).push_endpoint === b.target.endpoint ? { p256dh: b.target.p256dh, auth: b.target.auth, lead_minutes: 10 } : null);
      sent.push(init.body as Uint8Array);
      return new Response(null, { status: 201 });
    });
    const e = env({ COACH_USAGE: memoryKv().kv });
    const test = (endpoint: string, auth = true) => call("/push/test", { method: "POST", body: JSON.stringify({ endpoint }), headers: auth ? { Authorization: `Bearer ${"t".repeat(40)}` } : {} }, e);
    expect((await test(b.target.endpoint, false)).status).toBe(401);
    expect((await test("https://fcm.googleapis.com/fcm/send/someone-else")).status).toBe(404);
    expect(sent).toHaveLength(0);
    expect((await test(b.target.endpoint)).status).toBe(200);
    expect(JSON.parse(await decrypt(b, sent[0]))).toEqual({ type: "test" });
    for (let i = 0; i < 9; i++) await test(b.target.endpoint);
    expect((await test(b.target.endpoint)).status).toBe(429);
  });
});
