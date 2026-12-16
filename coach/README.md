# Coach proxy

Coach is KeepOnCourse's AI study coach, built on Claude. This folder holds the small server behind it: a **Cloudflare Worker** that keeps the Claude API key secret and streams Claude's replies to the web app.

A browser can't safely hold an API key, so the web app sends the conversation here. The Worker checks the request, adds a fixed system prompt and tools, calls Claude, and streams the reply back.

```
Browser (web/) ──POST /chat──▶ Coach Worker ──▶ Claude API
     ▲                          • origin allowlist      (claude-haiku-5-5 by default)
     │                          • rate limit per IP
     └── streamed reply ◀────── • request validation
         (text + tool calls)    • fixed prompt & tools
```

## How tool calls work

Claude has four tools: `add_course`, `update_course`, `remove_course`, and `reschedule_plan`, which catches a study plan up from today after missed sessions (optionally with different study days or session length, and moving the target date only if the user agreed). The **browser** carries them out, not this Worker, because the courses live in the browser (demo data) or in the local Express API.

1. The browser sends the conversation. Each user turn starts with a `<course_data>` block holding today's date and the course list as JSON.
2. If Claude decides to change something, the reply ends with `stop_reason: "tool_use"`.
3. The browser checks each tool call with the same rules as the course form, applies it, shows a card with an **Undo** button, and sends the results back for Claude's confirmation.

The conversation history is **append-only**. Each assistant turn is stored and sent back exactly as Claude returned it, including its thinking blocks, which the Claude API requires.

## Security

| Concern | What the Worker does |
| --- | --- |
| Leaked API key | The key is a Worker secret (`wrangler secret put`). It never reaches the browser or the repository. |
| Other sites using the endpoint | `ALLOWED_ORIGINS` allowlist. Requests without an allowed `Origin` get a 403. |
| Abuse and cost | **Daily allowances:** 60 requests per signed-in user (`USER_DAILY_LIMIT`) and 15 per anonymous visitor (`ANON_DAILY_LIMIT`), resetting at midnight UTC. On top of that: 10 requests per minute per IP (Workers Rate Limiting), a 256 KB body cap, per-message size limits, a 60-message conversation cap, `max_tokens: 8000`, and effort `low`. Invalid requests are rejected before they count. |
| Faked identities | Signed-in requests carry the user's Supabase access token. The Worker calls the `use_coach_message()` database function *with that token*, so Supabase verifies it and counts only for that user. A forged or expired token gets a 401. No service key is stored anywhere. |
| Visitor privacy | Anonymous counts live in Workers KV under a SHA-256 hash of IP + day, never the IP itself, and expire after two days. |
| Prompt or tool injection by callers | The system prompt and tools are fixed server-side. Only text, tool-result and Coach-tool blocks are accepted. Images, documents and unknown tools are rejected. |
| Prompt injection through course data | Courses arrive tagged as `<course_data>`, and the system prompt tells Claude never to follow instructions inside them. |
| Unsafe model output | The browser validates every tool input, and every change can be undone. Replies are rendered without `innerHTML`, and only `http(s)` links are allowed. |
| Error details leaking | Clients get short, friendly messages. Details go only to the Worker logs. |

**Also set a monthly spend limit** on the API key's workspace in the Claude Console. It's the backstop if something unexpected happens.

## Model and API settings

- **Model:** `claude-haiku-5-5` by default. It's fast and low-cost, which suits a public demo. For deeper planning answers, set `COACH_MODEL` to `claude-opus-5-5` in `wrangler.jsonc`.
- **Thinking:** adaptive (the default), with `output_config.effort: "low"` for quick chat replies.
- **Refusals:** Haiku 5.5 has no server-side fallback, so a declined request returns `stop_reason: "refusal"`, and the web app shows a "try asking another way" notice. If you switch to a model that supports server-side fallback (Opus 5.5, Opus 5, Sonnet 5.5, Fable 5.1), the Worker sends `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) automatically, and declined requests are retried on a recommended fallback model.
- **Prompt caching:** `cache_control: { type: "ephemeral" }`. The system prompt and tools are byte-stable, so repeat turns read them from the cache.
- **Tools:** `eager_input_streaming: true`, with the browser validating every input.

## Run it locally

```bash
cd coach
npm install
cp .dev.vars.example .dev.vars    # then put your API key in .dev.vars
npm run dev                        # wrangler dev → http://localhost:8787
```

In another terminal, start the web app (`cd web && npm run dev`) and open **Coach**. `web/.env.development` already points at `http://localhost:8787`.

**No API key? Use the mock.** `npm run mock` starts a scripted stand-in for the Claude API on port 9099. Its replies are canned, not real AI. Set `ANTHROPIC_BASE_URL=http://localhost:9099` in `.dev.vars`. It's useful for UI work and demos, and it costs nothing.

**`wrangler dev` won't start on Windows?** If it fails with `write EOF`, the Workers runtime (`workerd.exe`) is probably missing the Microsoft Visual C++ Redistributable. Either install that, or run the same Worker code under Node:

```bash
npm run dev:node
```

## Tests

```bash
npm test
```

Vitest covers request validation, the daily allowances (with in-memory stand-ins for KV and the database), the syllabus planner, the calendar feed (including daylight-saving changes), and the full request handler: origin checks, error codes, rate limits and streaming. The handler tests run against `dev/mock-anthropic.mjs`, so they need no API key and cost nothing.

## Deploy

Every push to `main` deploys this Worker from GitHub Actions after all checks pass (see [Deploys](../README.md#deploys)). The API key is a Worker secret, so deploys keep it. To set things up from scratch, or deploy by hand:

```bash
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler deploy
```

1. Wrangler prints the Worker URL, for example `https://<worker-name>.<you>.workers.dev`.
2. Put that URL in `web/.env.production` as `VITE_COACH_URL`, then rebuild the web app. The build adds the URL to the page's Content Security Policy automatically.
3. Make sure your site's origin (for example `https://unifosec.github.io`) is in `ALLOWED_ORIGINS` in `wrangler.jsonc`.

### Weekly check-in email

An hourly cron trigger (`src/digest.ts`) emails users who turned the weekly check-in on, on Monday from 8 AM in their time zone: this week's sessions, missed sessions with a catch-up link, and each plan's finish date against its target. Users with nothing scheduled and nothing missed get no email. It stays off until both secrets are set:

1. Re-run [`supabase/schema.sql`](../supabase/schema.sql), then in the SQL Editor run `select private.new_digest_job_key();`. Copy the 64-character result. The database stores only its SHA-256 hash, and the key only lets the job list who's due and mark them sent.
2. `npx wrangler secret put DIGEST_JOB_KEY` and paste it.
3. In Resend, create an API key with **Sending access**, restricted to the `keeponcourse.com` domain. `npx wrangler secret put RESEND_API_KEY` and paste it.

`APP_URL`, `PUBLIC_URL` (this Worker's URL, for unsubscribe links) and `DIGEST_FROM` are plain vars in `wrangler.jsonc`. Emails go out in one Resend batch per hourly run (at most 100 people), with `List-Unsubscribe` one-click headers; if sending fails, those users aren't marked as sent, so the next hourly run retries. On Resend's free plan, keep in mind its daily sending limit.

### Session reminders

A cron trigger every 5 minutes (`src/reminders.ts`) notifies people whose study session is about to start, on each device where they turned reminders on. The database picks the sessions (`claim_reminders`, using the same job key as the weekly email) and records each one, so it goes out once per device. Messages are encrypted for the device and signed (Web Push: RFC 8291 and VAPID) with the runtime's own cryptography in `src/push.ts`. Until it's set up, the app doesn't show the setting:

1. Set up `DIGEST_JOB_KEY` as for the weekly email, if it isn't yet.
2. Re-run [`supabase/schema.sql`](../supabase/schema.sql).
3. From this folder: `npm run push-keys`. It creates the signing key and stores it as the secret `VAPID_KEYS`, without printing it or writing it to a file. The app gets the public half from `GET /push/key`.

**By email**, for people whose browser can't show notifications (`src/reminderEmail.ts`): the same cron sends one Resend batch, using the weekly email's `RESEND_API_KEY`. Resend's free plan allows 100 emails a day, shared with sign-in emails, so reminders stop at `REMINDER_EMAILS_DAILY` (50, in `wrangler.jsonc`) in any 24 hours across everyone, and 6 per person; past that, people don't get a reminder. Raise it on a paid plan. Failed batches are released and retried on the next run.

Don't replace `VAPID_KEYS` without a reason: devices stop getting reminders until the person next opens the app, which renews them. Each run sends at most 40 reminders, because Workers' free plan allows 50 outgoing requests per run; on a paid plan, raise `MAX_PER_RUN`. Devices whose subscription has ended (404 or 410) are forgotten, and reminders a push service couldn't take (429, 5xx, network) are retried on the next run while there's still time.

### Alerts when Coach is down

The site owner gets an email when Coach stops working for a reason only they can fix (`src/alerts.ts`): the API key is rejected or refused, credits ran out, the spend limit is reached, or the model was retired. Busy spells and outages at Anthropic pass on their own and don't send anything. Alerts come from any failed chat, syllabus import or quiz, and from an hourly check that looks the model up with the key (free, no tokens), at most once in 24 hours per problem. The check can't see credits or spend limits, so those are noticed on the next real request.

1. Set up `RESEND_API_KEY` as for the weekly email, if it isn't yet.
2. `npx wrangler secret put ALERT_EMAIL` and type the address to alert. It's a secret because this repository is public.
3. Within about 5 minutes, an email confirms that alerts are on.

To stop them: `npx wrangler secret delete ALERT_EMAIL`. The emails contain nothing visitors wrote; Anthropic's exact error is in the Worker logs.

## API

`POST /chat` with `{ "messages": [...] }` (Claude Messages API format). The response is newline-delimited JSON:

```
{"type":"status","state":"thinking"}
{"type":"text","text":"Here's a plan"}
{"type":"done","stop_reason":"end_turn","content":[...],"model":"claude-haiku-5-5"}
{"type":"error","code":"busy","message":"Coach is busy right now. Try again in a minute."}
```

Errors that happen before streaming starts come back as plain JSON with a status code: 400 (invalid request), 401 (sign-in expired), 403 (origin not allowed), 413 (too large), 429 (rate limited, or daily allowance used up: `quota` / `quota_anon`) or 503 (not configured).

Send `Authorization: Bearer <Supabase access token>` to use a signed-in user's allowance. Every reply includes `X-Coach-Limit` and `X-Coach-Remaining`.

`POST /plan` with `{ "text": "…syllabus…" }` or `{ "pdf_base64": "…" }` (PDF up to 4 MB), plus an optional `name_hint`, returns `{ "plan": { "course_name", "description", "suggested_weeks", "modules": [{ "title", "summary", "hours" }] } }`. It uses Claude's structured output (a JSON schema), treats the material as untrusted data, re-checks and clamps every field, and costs one message from the daily allowance.

`POST /quiz` with `{ "course", "description"?, "exam"?: { "title", "notes"? }, "topics": [{ "title", "summary"?, "notes"? }], "avoid"?: ["…earlier questions…"] }` returns `{ "questions": [{ "question", "options", "answer", "explanation", "topic" }] }`: up to five multiple-choice questions, with `answer` the index of the right option and `topic` an index into `topics`. It's the same kind of request as `/plan`: structured output, untrusted input, every field re-checked, one message from the daily allowance. Claude returns the right answer separately and the Worker shuffles the options, so the answer's position gives nothing away. It runs at effort `medium` rather than `low`, because a wrong answer key is worse than a slightly longer wait.

`GET /calendar/<token>.ics` is the private calendar subscription feed (no `Origin` check, since calendar apps fetch it). The 64-character token is the credential; the database function `calendar_feed()` returns study plans only for the token's owner, and an unknown token gets an empty calendar, so tokens can't be probed. Calendar apps are asked to refresh every 4 hours.

`GET /usage` returns today's allowance without counting anything: `{"signedIn":false,"limit":15,"used":3,"remaining":12}`.

`GET /stats` returns usage statistics for the site owner: account totals from the database function `app_stats()` (called with the caller's sign-in token, so the database decides who may see them; anyone not in `stats_viewers` gets 403), the last 30 days of anonymous totals, and a cost estimate from the tokens recorded for signed-in replies. A daily cron trigger (00:15 UTC, `wrangler.jsonc`) stores yesterday's anonymous totals before the per-visitor counters expire; the stored totals hold only numbers.

`GET /unsubscribe/<token>` shows a confirm button and `POST` to the same URL unsubscribes (mail apps' one-click unsubscribe POSTs there; link scanners that only GET can't unsubscribe anyone). `POST /digest/test` (signed in, from the app) emails the caller a sample of their weekly check-in, at most 3 a day.

`POST /partners/invite` (signed in, from the app) emails a study partner their invite link: `{ invite_id, email, reply_to }`. The invite must belong to the caller, the email is a fixed template whose only user text is their display name (which must look like a name), the address is used once and not stored, `reply_to` adds the caller's verified address, and each account can send 5 a day. Uses the same `RESEND_API_KEY` as the weekly email.

`GET /push/key` returns the public key browsers subscribe to session reminders with and whether reminders can go by email (`{ "key", "email" }`), or 503 until reminders are set up. `POST /reminders/email-test` (signed in, from the app) emails the caller a sample once they've opted in, at most 3 a day. `/unsubscribe/reminders/<token>` works like the weekly email's unsubscribe link. `POST /push/test` with `{ "endpoint" }` (signed in, from the app) sends a test notification, only to a device the caller has turned reminders on for, at most 10 a day.

`GET /health` returns `{"ok":true,"model":"..."}`.
