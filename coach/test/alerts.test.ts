/**
 * Alerts to the site owner. Claude's errors come from a local server through
 * the real SDK, so this checks what the SDK actually throws; Resend is
 * replaced by a stub that keeps the emails.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAlertEmail, type CoachProblem } from "../src/alerts";
import worker, { type Env } from "../src/index";
import { memoryKv } from "./memoryKv";

const APP = "https://keeponcourse.com";
const realFetch = globalThis.fetch;
let server: http.Server;
let base = "";
let reply: { status: number; type: string; message: string; details?: object } | null = null; // null: everything works
const asked: string[] = [];
let sent: { to: string[]; subject: string; text: string; html: string }[] = [];
let keys: string[] = [];
let resendStatus = 200;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    req.resume();
    const ok = { id: "claude-haiku-5-5", type: "model", display_name: "Claude Haiku 5.5", created_at: "2026-01-01T00:00:00Z" };
    const body = reply ? { type: "error", error: { type: reply.type, message: reply.message, ...(reply.details && { details: reply.details }) }, request_id: "req_test" } : ok;
    res.writeHead(reply?.status ?? 200, { "Content-Type": "application/json", "x-should-retry": "false" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

beforeEach(() => {
  reply = null;
  resendStatus = 200;
  sent = [];
  keys = [];
  asked.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).startsWith("https://api.resend.com/")) return realFetch(input, init);
    if (resendStatus !== 200) return new Response("no", { status: resendStatus });
    sent.push(...JSON.parse(String(init?.body)));
    keys.push(new Headers(init?.headers).get("Idempotency-Key")!);
    return Response.json({ data: [] });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const makeEnv = (over: Partial<Env> = {}): Env => ({
  ANTHROPIC_API_KEY: "sk-ant-not-real",
  ANTHROPIC_BASE_URL: base,
  ALLOWED_ORIGINS: APP,
  ANON_DAILY_LIMIT: "50",
  COACH_USAGE: memoryKv().kv,
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL: "owner@example.com",
  ...over,
});

function context() {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  // Work can schedule more work
  return { ctx, settle: async () => { for (let i = 0; i < pending.length; i++) await pending[i]; } };
}
const BODIES = {
  "/quiz": { course: "Piano", topics: [{ title: "My secret topic" }] },
  "/plan": { text: "My secret topic. Week 1: Scales. Week 2: Chords. Week 3: Songs." },
  "/chat": { messages: [{ role: "user", content: [{ type: "text", text: "My secret topic" }] }] },
};
async function ask(env: Env, path: keyof typeof BODIES = "/quiz") {
  const { ctx, settle } = context();
  const response = await worker.fetch(new Request(`https://coach.example${path}`, { method: "POST", headers: { Origin: APP, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify(BODIES[path]) }), env, ctx);
  const text = await response.text();
  await settle();
  return text;
}
async function cron(env: Env, schedule: string) {
  const { ctx, settle } = context();
  await worker.scheduled({ cron: schedule, scheduledTime: 0, noRetry() {} } as ScheduledController, env, ctx);
  await settle();
}
const HOURLY = "5 * * * *";
const EVERY_5 = "*/5 * * * *";
const BAD_KEY = { status: 401, type: "authentication_error", message: "invalid x-api-key" };

describe("what gets an alert", () => {
  it.each<[string, NonNullable<typeof reply>, RegExp]>([
    ["a rejected key", BAD_KEY, /rejected Coach's API key/],
    ["a refused key", { status: 403, type: "permission_error", message: "no" }, /refused Coach's request/],
    ["no credits", { status: 400, type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." }, /out of credits/],
    ["a billing problem", { status: 402, type: "billing_error", message: "Payment" }, /out of credits/],
    ["the spend limit", { status: 400, type: "invalid_request_error", message: "You have reached your specified API usage limits." }, /spend limit/],
    ["the monthly spend cap", { status: 429, type: "rate_limit_error", message: "Spend cap", details: { error_code: "enforced_spend_limit_reached" } }, /spend limit/],
    ["a retired model", { status: 404, type: "not_found_error", message: "model: claude-old" }, /doesn't recognize the AI model/],
  ])("%s", async (_label, error, text) => {
    reply = error;
    const answer = await ask(makeEnv());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["owner@example.com"], subject: "Coach isn't working on KeepOnCourse" });
    expect(sent[0].text).toMatch(text);
    // Visitors get a plain message, and the email has nothing of theirs or the key
    expect(JSON.parse(answer)).toEqual({ error: "Coach is unavailable right now. Please try again later.", code: "unavailable" });
    expect(sent[0].html + sent[0].text).not.toMatch(/secret topic|sk-ant/);
  });

  it.each<[string, NonNullable<typeof reply>]>([
    ["a busy minute", { status: 429, type: "rate_limit_error", message: "Too many requests" }],
    ["an outage", { status: 500, type: "api_error", message: "Internal" }],
    ["an overloaded service", { status: 529, type: "overloaded_error", message: "Overloaded" }],
    ["one bad request", { status: 400, type: "invalid_request_error", message: "messages: too long" }],
  ])("not %s", async (_label, error) => {
    reply = error;
    await ask(makeEnv());
    expect(sent).toHaveLength(0);
  });

  it("from chat and syllabus import too", async () => {
    reply = BAD_KEY;
    for (const path of ["/chat", "/plan"] as const) {
      sent = [];
      expect(await ask(makeEnv(), path)).toContain("Coach is unavailable right now.");
      expect(sent).toHaveLength(1);
    }
  });
});

describe("how often", () => {
  it("once per problem, however many people run into it", async () => {
    const env = makeEnv();
    reply = BAD_KEY;
    for (let i = 0; i < 4; i++) await ask(env);
    await cron(env, HOURLY);
    expect(sent).toHaveLength(1);
    reply = { status: 402, type: "billing_error", message: "Payment" };
    await ask(env);
    expect(sent).toHaveLength(2);
  });

  it("the same email and key when two fail at the same moment, so Resend sends one", async () => {
    const kv = memoryKv().kv;
    vi.spyOn(kv, "get").mockResolvedValue(null as never); // neither sees the other's flag yet
    reply = BAD_KEY;
    await Promise.all([ask(makeEnv({ COACH_USAGE: kv })), ask(makeEnv({ COACH_USAGE: kv }))]);
    expect(new Set(keys).size).toBe(1);
    expect(sent[0]).toEqual(sent[1]);
  });

  it("forgets after 24 hours", async () => {
    const kv = memoryKv().kv;
    const put = vi.spyOn(kv, "put");
    reply = BAD_KEY;
    await ask(makeEnv({ COACH_USAGE: kv }));
    expect(put).toHaveBeenCalledWith("alert:coach:key", "1", { expirationTtl: 86_400 });
  });

  it("tries again if the email couldn't be sent, and still answers the visitor", async () => {
    const env = makeEnv();
    reply = BAD_KEY;
    resendStatus = 500;
    expect(await ask(env)).toContain("Coach is unavailable right now.");
    resendStatus = 200;
    await ask(env);
    expect(sent).toHaveLength(1);
  });
});

describe("the hourly check", () => {
  it("finds a dead key before a visitor does, without using any tokens", async () => {
    const env = makeEnv();
    await cron(env, HOURLY);
    expect(asked).toEqual(["GET /v1/models/claude-haiku-5-5"]);
    expect(sent).toHaveLength(0);
    reply = BAD_KEY;
    await cron(env, HOURLY);
    expect(sent).toHaveLength(1);
  });

  it("notices a missing key", async () => {
    await cron(makeEnv({ ANTHROPIC_API_KEY: "" }), HOURLY);
    expect(sent[0].text).toContain("wrangler secret put ANTHROPIC_API_KEY");
  });
});

describe("setting it up", () => {
  it("confirms once that alerts arrive", async () => {
    const env = makeEnv();
    await cron(env, EVERY_5);
    await cron(env, EVERY_5);
    expect(sent.map((e) => e.subject)).toEqual(["Coach alerts are on"]);
    await cron({ ...env, ALERT_EMAIL: "new@example.com" }, EVERY_5);
    expect(sent[1].to).toEqual(["new@example.com"]);
  });

  it("does nothing without an address, or with a broken one", async () => {
    reply = BAD_KEY;
    for (const ALERT_EMAIL of [undefined, "", "not an address"]) {
      const env = makeEnv({ ALERT_EMAIL });
      await ask(env);
      await cron(env, EVERY_5);
      await cron(env, HOURLY);
    }
    expect(sent).toHaveLength(0);
  });
});

it("says how to fix every problem", () => {
  for (const problem of ["key", "access", "credits", "limit", "model"] satisfies CoachProblem[]) {
    const { text, html } = buildAlertEmail(problem);
    expect(text).toContain("How to fix it:\n1. ");
    expect(html).toContain("<ol");
  }
});
