/**
 * Session reminders by email (opt-in), for people whose browser can't show
 * notifications or has them blocked.
 *
 * Runs with the notification job every 5 minutes. claim_reminder_emails picks
 * the sessions about to start and records them, so each goes out once; if
 * sending fails they're released and the next run tries again. Resend's daily
 * allowance is shared with sign-in emails, so the database stops at
 * REMINDER_EMAILS_DAILY emails in 24 hours across everyone, and 6 per person.
 *
 * GET/POST /unsubscribe/reminders/<token>  one-click unsubscribe (digest.ts)
 * POST /reminders/email-test               sends the caller a sample
 */
import { escapeHtml, rpc, sendBatch, sha256, type DigestEnv } from "./digest";
import { bearerToken, limitOf } from "./usage";

export interface ReminderEmailEnv extends DigestEnv {
  /** Most reminder emails in any 24 hours, across everyone */
  REMINDER_EMAILS_DAILY?: string;
}

interface DueEmail {
  user_id: string;
  session_key: string;
  email: string;
  unsubscribe_token: string;
  course: string;
  title: string;
  /** "YYYY-MM-DD" and "HH:MM", in the person's own time zone */
  date: string;
  time: string;
  minutes: number;
  starts_at: string;
}

const TOKEN = /^[0-9a-f]{64}$/;
const TESTS_PER_DAY = 3;

/** "19:05" → "7:05 PM" */
export function clock(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function buildReminderEmail(
  session: Pick<DueEmail, "course" | "title" | "time" | "minutes">,
  { appUrl = "https://keeponcourse.com", unsubscribeUrl, started = false, sample = false }: { appUrl?: string; unsubscribeUrl: string | null; started?: boolean; sample?: boolean },
): { subject: string; html: string; text: string } {
  const title = oneLine(session.title);
  const course = oneLine(session.course);
  const at = clock(session.time);
  const when = `${started ? "started" : "starts"} at ${at}`;
  const subject = `${sample ? "Sample: " : ""}${title} ${when}`;
  const link = `${appUrl.replace(/\/+$/, "")}/#/calendar`;
  const footer = "You're getting this because you turned on session reminders by email in your KeepOnCourse account.";
  const text = [
    `${title} ${when}`,
    `${course} · ${session.minutes} min`,
    "",
    "Start the timer, or move the session if now doesn't suit:",
    link,
    "",
    "--",
    footer,
    ...(unsubscribeUrl ? [`Stop these emails: ${unsubscribeUrl}`] : []),
  ].join("\n");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="color-scheme" content="light only" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f8fc;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f8fc;padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e3e9f2;border-radius:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f1a2e;">
<tr><td style="padding:28px 32px 0;font-size:15px;font-weight:800;color:#6d28d9;">KeepOnCourse</td></tr>
<tr><td style="padding:14px 32px 0;">
  <h1 style="margin:0 0 8px;font-size:21px;line-height:1.35;font-weight:800;">${escapeHtml(title)} ${when}</h1>
  <p style="margin:0;font-size:15px;line-height:1.6;color:#5a6b85;">${escapeHtml(course)} · ${session.minutes} min</p>
</td></tr>
<tr><td style="padding:22px 32px 0;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#7c3aed;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">Start or move it</a></td></tr>
<tr><td style="padding:24px 32px 28px;"><hr style="border:0;border-top:1px solid #e3e9f2;margin:0 0 14px;" />
  <p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">${footer}${unsubscribeUrl ? ` <a href="${escapeHtml(unsubscribeUrl)}" style="color:#6d28d9;">Stop these emails</a>` : ""}</p>
</td></tr>
</table></td></tr></table>
</body></html>`;
  return { subject, html, text };
}

const unsubscribeUrlFor = (env: ReminderEmailEnv, token: string) =>
  TOKEN.test(token) && env.PUBLIC_URL ? `${env.PUBLIC_URL.replace(/\/+$/, "")}/unsubscribe/reminders/${token}` : null;

/** Cron job: emails the reminders due now, in one batch. */
export async function runReminderEmails(env: ReminderEmailEnv, now = new Date()): Promise<{ due: number; sent: number }> {
  const none = { due: 0, sent: 0 };
  if (!env.RESEND_API_KEY || !env.DIGEST_JOB_KEY || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) return none; // not set up yet
  const response = await rpc(env, "claim_reminder_emails", { job_key: env.DIGEST_JOB_KEY, daily_cap: limitOf(env.REMINDER_EMAILS_DAILY, 50) });
  if (!response.ok) {
    console.error("claim_reminder_emails failed:", response.status, await response.text().catch(() => ""));
    return none;
  }
  const due = (await response.json()) as DueEmail[];
  if (!Array.isArray(due) || !due.length) return none;
  try {
    const emails = due.map((d) => {
      const unsubscribeUrl = unsubscribeUrlFor(env, d.unsubscribe_token);
      return { ...buildReminderEmail(d, { appUrl: env.APP_URL, unsubscribeUrl, started: Date.parse(d.starts_at) < now.getTime() }), to: d.email, unsubscribeUrl };
    });
    // The same key for the same emails, so a retry after a lost reply doesn't send them twice
    const key = `reminders-${(await sha256(due.map((d) => `${d.user_id}/${d.session_key}`).sort().join(","))).slice(0, 48)}`;
    await sendBatch(env, emails, key);
    return { due: due.length, sent: due.length };
  } catch (error) {
    console.error("Reminder emails failed:", error);
    const released = await rpc(env, "release_reminder_emails", { job_key: env.DIGEST_JOB_KEY, retry: due.map(({ user_id, session_key }) => ({ user_id, session_key })) });
    if (!released.ok) console.error("release_reminder_emails failed:", released.status, await released.text().catch(() => ""));
    return { due: due.length, sent: 0 };
  }
}

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

/** POST /reminders/email-test: a sample, only to the caller's own address and only once they've opted in. */
export async function handleReminderEmailTest(request: Request, env: ReminderEmailEnv, cors: Record<string, string>): Promise<Response> {
  const token = bearerToken(request);
  if (!token) return json({ error: "Sign in to send a test.", code: "auth" }, 401, cors);
  if (!env.RESEND_API_KEY || !env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) return json({ error: "Email reminders aren't set up yet.", code: "config" }, 503, cors);
  const response = await rpc(env, "my_reminder_email", {}, token);
  if (response.status === 401 || response.status === 403) return json({ error: "Your sign-in has expired. Please sign in again.", code: "auth" }, 401, cors);
  if (!response.ok) {
    console.error("my_reminder_email failed:", response.status, await response.text().catch(() => ""));
    return json({ error: "Couldn't send the test. Try again shortly.", code: "unavailable" }, 503, cors);
  }
  const setting = (await response.json()) as { email?: string; unsubscribe_token: string } | null;
  if (!setting?.email) return json({ error: "Email reminders are off. Turn them on first.", code: "off" }, 404, cors);

  const limitKey = `reminder-email-test:${new Date().toISOString().slice(0, 10)}:${await sha256(setting.email.toLowerCase())}`;
  const count = Number((await env.COACH_USAGE?.get(limitKey)) ?? 0) || 0;
  if (count >= TESTS_PER_DAY) return json({ error: `You've sent ${TESTS_PER_DAY} tests today. Try again tomorrow.`, code: "quota" }, 429, cors);
  await env.COACH_USAGE?.put(limitKey, String(count + 1), { expirationTtl: 2 * 24 * 60 * 60 });

  const unsubscribeUrl = unsubscribeUrlFor(env, setting.unsubscribe_token);
  const email = buildReminderEmail({ course: "Your course", title: "Your next module", time: "19:00", minutes: 45 }, { appUrl: env.APP_URL, unsubscribeUrl, sample: true });
  try {
    await sendBatch(env, [{ ...email, to: setting.email, unsubscribeUrl }], `${limitKey}-${count + 1}`);
  } catch (error) {
    console.error("Reminder test email failed:", error);
    return json({ error: "Couldn't send the test. Try again shortly.", code: "unavailable" }, 502, cors);
  }
  return json({ ok: true, to: setting.email }, 200, cors);
}
