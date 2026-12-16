import Anthropic from "@anthropic-ai/sdk";
import { escapeHtml, sendBatch, sha256, type DigestEnv } from "./digest";
import { isEmail } from "./invite";

/**
 * Emails the site owner when Coach stops working for a reason only they can
 * fix: the API key is rejected, credits ran out, the spend limit is reached,
 * or the model is gone. Busy spells and outages at Anthropic pass on their
 * own, so they never send anything.
 *
 * Sent from wherever a request to Claude fails, plus an hourly check of the
 * key and model (free: it uses no tokens), at most once in 24 hours per
 * problem. The address is the secret ALERT_EMAIL, because this repository is
 * public; without it, nothing is sent. The emails never contain what visitors
 * wrote, the key, or Anthropic's error text (that's in the Worker logs).
 */
export interface AlertEnv extends DigestEnv {
  ANTHROPIC_API_KEY: string;
  ANTHROPIC_BASE_URL?: string;
  /** Where to tell the owner that Coach is down */
  ALERT_EMAIL?: string;
}

export type CoachProblem = "key" | "access" | "credits" | "limit" | "model";

const DAY = 24 * 60 * 60;

const PROBLEMS: Record<CoachProblem, { what: string; fix: string[] }> = {
  key: {
    what: "Anthropic rejected Coach's API key. It may have been deleted, disabled or replaced.",
    fix: [
      "Open platform.claude.com, go to API keys, and create a new key.",
      "In the project's coach folder, run: npx wrangler secret put ANTHROPIC_API_KEY",
      "Paste the key when it asks. It works right away, with no deploy needed.",
    ],
  },
  access: {
    what: "Anthropic refused Coach's request, although it recognized the API key.",
    fix: ["Try Coach yourself: if it works, this has passed.", "If it doesn't, open platform.claude.com and check that the key's workspace is active and may use Coach's model."],
  },
  credits: {
    what: "Your Anthropic account is out of credits, or a payment didn't go through.",
    fix: ["Open platform.claude.com and go to Billing.", "Add credits or fix the payment. Coach then works again by itself."],
  },
  limit: {
    what: "Your Anthropic spend limit has been reached, so requests are refused until it resets.",
    fix: ["Open platform.claude.com and check the recent usage for anything you don't expect.", "Raise the limit there, or leave it: Coach works again when it resets."],
  },
  model: {
    what: "Anthropic doesn't recognize the AI model Coach is set to use. It may have been retired.",
    fix: ["Set COACH_MODEL in coach/wrangler.jsonc to a current model, then deploy."],
  },
};

/** What the owner has to fix, or null when it's something that passes or concerns one request. */
export function coachProblem(error: unknown): CoachProblem | null {
  if (!(error instanceof Anthropic.APIError)) return null;
  const details = (error.error as { error?: { details?: { error_code?: unknown } } } | undefined)?.error?.details;
  switch (error.status) {
    case 401:
      return "key";
    case 402:
      return "credits";
    case 403:
      return "access";
    case 404:
      return "model";
    case 429:
      // Most 429s are a busy minute; this one lasts until the limit resets
      return details?.error_code === "enforced_spend_limit_reached" ? "limit" : null;
    case 400:
      // Account problems also come back as a 400
      if (/usage limits?\b/i.test(error.message)) return "limit";
      return /credit balance|billing/i.test(error.message) ? "credits" : null;
    default:
      return null;
  }
}

export function buildAlertEmail(problem: CoachProblem): { subject: string; html: string; text: string } {
  const { what, fix } = PROBLEMS[problem];
  return layout(
    "Coach isn't working on KeepOnCourse",
    [what, "Until it's fixed, chat, syllabus import and quizzes don't work, and visitors are told that Coach is unavailable. The rest of the site isn't affected."],
    fix,
    "You won't get another email about this problem for 24 hours, even if it continues.",
  );
}

const welcomeEmail = () =>
  layout(
    "Coach alerts are on",
    ["KeepOnCourse will email you here if Coach stops working because of its API key, your Anthropic credits or spend limit, or a retired model.", "Nothing is wrong now. This one-time email shows that alerts can reach you."],
    [],
    "To stop alerts, run this in the project's coach folder: npx wrangler secret delete ALERT_EMAIL",
  );

// No times or request ids: two failures at once build the same email, so Resend sends it once
function layout(subject: string, paragraphs: string[], steps: string[], footer: string): { subject: string; html: string; text: string } {
  const text = [subject, "", ...paragraphs.flatMap((p) => [p, ""]), ...(steps.length ? ["How to fix it:", ...steps.map((s, i) => `${i + 1}. ${s}`), ""] : []), "--", footer].join("\n");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="color-scheme" content="light only" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f8fc;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f8fc;padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e3e9f2;border-radius:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f1a2e;">
<tr><td style="padding:28px 32px 0;font-size:15px;font-weight:800;color:#6d28d9;">KeepOnCourse</td></tr>
<tr><td style="padding:14px 32px 0;font-size:15px;line-height:1.6;">
  <h1 style="margin:0 0 12px;font-size:21px;line-height:1.35;font-weight:800;">${escapeHtml(subject)}</h1>
  ${paragraphs.map((p) => `<p style="margin:0 0 12px;">${escapeHtml(p)}</p>`).join("\n  ")}
  ${steps.length ? `<p style="margin:18px 0 6px;font-weight:700;">How to fix it</p>\n  <ol style="margin:0;padding-left:20px;">${steps.map((s) => `<li style="margin:0 0 6px;overflow-wrap:anywhere;">${escapeHtml(s)}</li>`).join("")}</ol>` : ""}
</td></tr>
<tr><td style="padding:20px 32px 28px;"><hr style="border:0;border-top:1px solid #e3e9f2;margin:0 0 14px;" /><p style="margin:0;font-size:12.5px;line-height:1.6;color:#5a6b85;">${escapeHtml(footer)}</p></td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject, html, text };
}

/** Sends one email to the owner unless `flag` says it already went out. Never throws: an alert must not break a reply. */
async function sendOnce(env: AlertEnv, flag: string, idempotencyKey: string, email: ReturnType<typeof layout>, expirationTtl?: number): Promise<boolean> {
  const to = env.ALERT_EMAIL?.trim();
  // Without the counters' storage there's no way to send it only once
  if (!to || !env.RESEND_API_KEY || !env.COACH_USAGE) return false;
  if (!isEmail(to)) {
    console.error("ALERT_EMAIL isn't an email address, so alerts can't be sent.");
    return false;
  }
  try {
    if (await env.COACH_USAGE.get(flag)) return false;
    await env.COACH_USAGE.put(flag, "1", expirationTtl ? { expirationTtl } : {});
    try {
      await sendBatch(env, [{ ...email, to, unsubscribeUrl: null }], idempotencyKey);
      return true;
    } catch (error) {
      await env.COACH_USAGE.delete(flag); // the next failure tries again
      throw error;
    }
  } catch (error) {
    console.error("Alert email failed:", error);
    return false;
  }
}

/** Tells the owner about a failed request to Claude, if it's theirs to fix. */
export async function alertOwner(env: AlertEnv, problem: CoachProblem | null, now = new Date()): Promise<boolean> {
  if (!problem) return false;
  return sendOnce(env, `alert:coach:${problem}`, `coach-alert-${problem}-${now.toISOString().slice(0, 10)}`, buildAlertEmail(problem), DAY);
}

/** Once per address: shows the owner that alerts are set up and arrive. */
export async function confirmAlerts(env: AlertEnv): Promise<boolean> {
  const to = env.ALERT_EMAIL?.trim();
  if (!to) return false;
  const id = (await sha256(to.toLowerCase())).slice(0, 24);
  return sendOnce(env, `alert:on:${id}`, `coach-alerts-on-${id}`, welcomeEmail());
}

/**
 * Hourly: is the key accepted, and does the model exist? Looking a model up is
 * free, so this finds a dead key before a visitor does. It can't see credits
 * or spend limits; those show up on the next real request.
 */
export async function checkCoach(env: AlertEnv, model: string): Promise<CoachProblem | null> {
  if (!env.ALERT_EMAIL) return null;
  let problem: CoachProblem | null = null;
  if (!env.ANTHROPIC_API_KEY) problem = "key";
  else {
    try {
      const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined, maxRetries: 1, timeout: 20_000 });
      await client.models.retrieve(model);
    } catch (error) {
      problem = coachProblem(error);
      console.error("Coach check failed:", error);
    }
  }
  await alertOwner(env, problem);
  return problem;
}
