import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { buildReminderEmail, clock, runReminderEmails } from "../src/reminderEmail";
import { memoryKv } from "./memoryKv";

const TOKEN = "e".repeat(64);
const JOB_KEY = "a".repeat(64);
const NOW = new Date("2026-12-16T00:50:00Z");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

const env = (overrides: Partial<Env> = {}): Env => ({
  ANTHROPIC_API_KEY: "x",
  ALLOWED_ORIGINS: "https://keeponcourse.com",
  SUPABASE_URL: "https://db.example",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  RESEND_API_KEY: "re_test_not_real",
  DIGEST_JOB_KEY: JOB_KEY,
  APP_URL: "https://keeponcourse.com",
  PUBLIC_URL: "https://coach.example",
  REMINDER_EMAILS_DAILY: "50",
  ...overrides,
});

const due = (id: string, extra = {}) => ({ user_id: id, session_key: `7:2026-12-15:20:00:0`, email: `${id}@example.com`, unsubscribe_token: TOKEN, course: "Piano", title: "Scales", date: "2026-12-15", time: "20:00", minutes: 45, starts_at: "2026-12-16T01:00:00+00:00", ...extra });

function stub(rows: unknown[], resendStatus = 200, setting: unknown = null) {
  const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    if (url.endsWith("/claim_reminder_emails")) return Response.json(rows);
    if (url.endsWith("/release_reminder_emails")) return new Response(null, { status: 204 });
    if (url.endsWith("/my_reminder_email")) return Response.json(setting);
    if (url.endsWith("/unsubscribe_reminders")) return Response.json(true);
    if (url.includes("resend.com")) return Response.json({}, { status: resendStatus });
    return new Response("unexpected", { status: 500 });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reminder email", () => {
  it("says what starts when, safely", () => {
    const email = buildReminderEmail({ course: "Art & <b>Craft</b>", title: "Line one\r\nBcc: x@evil.example", time: "00:05", minutes: 30 }, { unsubscribeUrl: "https://coach.example/u" });
    expect(email.subject).toBe("Line one Bcc: x@evil.example starts at 12:05 AM");
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).toContain("Art &amp; &lt;b&gt;Craft&lt;/b&gt;");
    expect(email.html).not.toContain("<b>Craft");
    expect(email.text).toContain("https://keeponcourse.com/#/calendar");
    expect(email.text).toContain("Stop these emails: https://coach.example/u");
    expect([clock("12:00"), clock("13:30"), clock("09:07")]).toEqual(["12:00 PM", "1:30 PM", "9:07 AM"]);
  });

  it("does nothing until email is set up", async () => {
    const calls = stub([due("a")]);
    await runReminderEmails(env({ RESEND_API_KEY: undefined }), NOW);
    await runReminderEmails(env({ DIGEST_JOB_KEY: undefined }), NOW);
    expect(calls).toHaveLength(0);
  });

  it("sends one batch with one-click unsubscribe, within the daily limit", async () => {
    const calls = stub([due("a"), due("b", { starts_at: "2026-12-16T00:48:00+00:00", time: "19:48" })]);
    expect(await runReminderEmails(env(), NOW)).toEqual({ due: 2, sent: 2 });
    expect(calls[0].body).toEqual({ job_key: JOB_KEY, daily_cap: 50 });
    expect(calls).toHaveLength(2);
    const [a, b] = calls[1].body;
    expect(a).toMatchObject({ to: ["a@example.com"], subject: "Scales starts at 8:00 PM" });
    expect(a.headers).toEqual({ "List-Unsubscribe": `<https://coach.example/unsubscribe/reminders/${TOKEN}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(b.subject).toBe("Scales started at 7:48 PM");
  });

  it("releases them when sending fails, and retries with the same key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls = stub([due("a"), due("b")], 500);
    expect(await runReminderEmails(env(), NOW)).toEqual({ due: 2, sent: 0 });
    expect(calls.at(-1)!.body).toEqual({ job_key: JOB_KEY, retry: [{ user_id: "a", session_key: "7:2026-12-15:20:00:0" }, { user_id: "b", session_key: "7:2026-12-15:20:00:0" }] });
    const again = stub([due("b"), due("a")]);
    await runReminderEmails(env(), NOW);
    expect(again[1].headers["Idempotency-Key"]).toBe(calls[1].headers["Idempotency-Key"]);
  });

  it("unsubscribes from reminders without touching the weekly email", async () => {
    const calls = stub([]);
    const url = `https://coach.example/unsubscribe/reminders/${TOKEN}`;
    const get = await worker.fetch(new Request(url) as never, env(), ctx);
    expect(await get.text()).toContain("session reminder");
    expect(calls).toHaveLength(0); // opening the link changes nothing
    const post = await worker.fetch(new Request(url, { method: "POST", body: "List-Unsubscribe=One-Click" }) as never, env(), ctx);
    expect(await post.text()).toContain("unsubscribed</h1>");
    expect(calls.map((c) => c.url.split("/").at(-1))).toEqual(["unsubscribe_reminders"]);
    expect(calls[0].body).toEqual({ token: TOKEN });
  });

  it("sends a test only to the caller, once opted in, 3 times a day", async () => {
    const e = env({ COACH_USAGE: memoryKv().kv });
    const test = (auth = true) =>
      worker.fetch(new Request("https://coach.example/reminders/email-test", { method: "POST", headers: { Origin: "https://keeponcourse.com", ...(auth ? { Authorization: `Bearer ${"t".repeat(40)}` } : {}) } }) as never, e, ctx);
    stub([], 200, null);
    expect((await test(false)).status).toBe(401);
    expect((await test()).status).toBe(404);
    const calls = stub([], 200, { email: "me@example.com", unsubscribe_token: TOKEN });
    expect(await (await test()).json()).toEqual({ ok: true, to: "me@example.com" });
    expect(calls.at(-1)!.body[0].to).toEqual(["me@example.com"]);
    await test();
    await test();
    expect((await test()).status).toBe(429);
  });
});
