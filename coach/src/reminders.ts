/**
 * Session reminders (opt-in, per browser): a notification shortly before each
 * study session.
 *
 * A cron trigger every 5 minutes asks the database which sessions are about
 * to start (claim_reminders, authorised by the same job key as the weekly
 * email). Claiming records them, so each goes out once per device. Afterwards
 * finish_reminders forgets browsers that have unsubscribed, and releases
 * reminders a push service couldn't take just now so the next run retries.
 *
 * GET  /push/key   the public key browsers subscribe with, and whether reminders
 *                  can go by email instead (503 until set up)
 * POST /push/test  sends the signed-in caller's browser a test notification
 */
import { rpc, sha256 } from "./digest";
import { loadVapidKeys, sendPush, type PushResult, type PushTarget } from "./push";
import type { ReminderEmailEnv } from "./reminderEmail";
import { bearerToken } from "./usage";

export interface RemindersEnv extends ReminderEmailEnv {
  /** Secret, see push.ts */
  VAPID_KEYS?: string;
}

interface Due extends PushTarget {
  device_id: number;
  session_key: string;
  starts_at: string;
  course_id: number;
  course: string;
  title: string;
  module: number;
  date: string;
  time: string;
  minutes: number;
}

/** Each reminder is one outgoing request, and Workers' free plan allows 50 per run. */
const MAX_PER_RUN = 40;
/** A reminder that arrives later than this after the start is noise (the phone was off) */
const USEFUL_AFTER_START_S = 15 * 60;
const TESTS_PER_DAY = 10;

const subjectOf = (env: RemindersEnv) => env.APP_URL || "https://keeponcourse.com";

/** Cron job: sends the reminders due now. */
export async function runReminders(env: RemindersEnv, now = new Date()): Promise<{ due: number; sent: number; gone: number; retry: number }> {
  const none = { due: 0, sent: 0, gone: 0, retry: 0 };
  if (!env.VAPID_KEYS || !env.DIGEST_JOB_KEY || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) return none; // not set up yet
  const keys = await loadVapidKeys(env.VAPID_KEYS);
  if (!keys) return none;

  const response = await rpc(env, "claim_reminders", { job_key: env.DIGEST_JOB_KEY, max_rows: MAX_PER_RUN });
  if (!response.ok) {
    console.error("claim_reminders failed:", response.status, await response.text().catch(() => ""));
    return none;
  }
  const due = (await response.json()) as Due[];
  if (!Array.isArray(due) || !due.length) return none;

  const results = await Promise.all(
    due.map((r): Promise<PushResult> => {
      const untilStart = (Date.parse(r.starts_at) - now.getTime()) / 1000;
      const message = { type: "session", course_id: r.course_id, course: r.course, title: r.title, module: r.module, date: r.date, time: r.time, minutes: r.minutes };
      return sendPush(keys, r, message, { subject: subjectOf(env), ttlSeconds: untilStart + USEFUL_AFTER_START_S }).catch(() => "failed" as const);
    }),
  );
  const gone = [...new Set(due.filter((_, i) => results[i] === "gone").map((r) => r.device_id))];
  const retry = due.filter((_, i) => results[i] === "retry").map(({ device_id, session_key }) => ({ device_id, session_key }));
  if (gone.length || retry.length) {
    const finished = await rpc(env, "finish_reminders", { job_key: env.DIGEST_JOB_KEY, gone, retry });
    if (!finished.ok) console.error("finish_reminders failed:", finished.status, await finished.text().catch(() => ""));
  }
  return { due: due.length, sent: results.filter((r) => r === "sent").length, gone: gone.length, retry: retry.length };
}

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

const notSetUp = (cors: Record<string, string>) => json({ error: "Reminders aren't set up yet.", code: "config" }, 503, cors);

export async function handlePushKey(env: RemindersEnv, cors: Record<string, string>): Promise<Response> {
  const keys = env.DIGEST_JOB_KEY ? await loadVapidKeys(env.VAPID_KEYS) : null;
  return keys ? json({ key: keys.publicKey, email: Boolean(env.RESEND_API_KEY) }, 200, cors) : notSetUp(cors);
}

/** POST /push/test { endpoint }: only to a browser the caller has turned reminders on for. */
export async function handlePushTest(request: Request, env: RemindersEnv, cors: Record<string, string>): Promise<Response> {
  const token = bearerToken(request);
  if (!token) return json({ error: "Sign in to send a test.", code: "auth" }, 401, cors);
  const keys = await loadVapidKeys(env.VAPID_KEYS);
  if (!keys || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) return notSetUp(cors);

  const body = (await request.text().then((t) => (t.length <= 4096 ? JSON.parse(t) : null)).catch(() => null)) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint !== "string") return json({ error: "The request wasn't valid.", code: "bad_request" }, 400, cors);
  const endpoint = body.endpoint;

  const response = await rpc(env, "my_push_device", { push_endpoint: endpoint }, token);
  if (response.status === 401 || response.status === 403) return json({ error: "Your sign-in has expired. Please sign in again.", code: "auth" }, 401, cors);
  if (!response.ok) {
    console.error("my_push_device failed:", response.status, await response.text().catch(() => ""));
    return json({ error: "Couldn't send the test. Try again shortly.", code: "unavailable" }, 503, cors);
  }
  const device = (await response.json()) as { p256dh: string; auth: string } | null;
  if (!device) return json({ error: "Reminders are off in this browser. Turn them on first.", code: "off" }, 404, cors);

  const limitKey = `push-test:${new Date().toISOString().slice(0, 10)}:${await sha256(endpoint)}`;
  const count = Number((await env.COACH_USAGE?.get(limitKey)) ?? 0) || 0;
  if (count >= TESTS_PER_DAY) return json({ error: "That's enough tests for today. Try again tomorrow.", code: "quota" }, 429, cors);
  await env.COACH_USAGE?.put(limitKey, String(count + 1), { expirationTtl: 2 * 24 * 60 * 60 });

  const result = await sendPush(keys, { endpoint, p256dh: device.p256dh, auth: device.auth }, { type: "test" }, { subject: subjectOf(env), ttlSeconds: 120 });
  if (result === "sent") return json({ ok: true }, 200, cors);
  if (result === "gone") return json({ error: "This browser stopped accepting notifications. Turn reminders off and on again.", code: "gone" }, 410, cors);
  return json({ error: "The browser's notification service didn't take it. Try again shortly.", code: "unavailable" }, 502, cors);
}
