# KeepOnCourse web app

KeepOnCourse helps anyone finish the courses they start. You track courses from **Not Started** to **Completed** on a drag-and-drop board, see your progress and upcoming deadlines at a glance, and chat with Coach, an AI study coach, to plan and catch up.

It's a TypeScript app built with Vite, with no UI framework. It builds to a static site, deployed to Cloudflare at **https://keeponcourse.com**, and it can also use the course API in the parent folder.

## Features

- **Landing page** (`#/welcome`): first-time visitors opening the bare address see what KeepOnCourse is for (headline, the three steps, features, screenshots) with **Try it now** and **Sign in**; returning visitors, signed-in users and direct links go straight to the app. Screenshots and the 1200×630 link-preview image (`og.jpg`, with Open Graph and Twitter tags) are taken from the running app's demo data with `npm run screenshots`.
- **Getting started** (new accounts): a checklist on the Overview (add a course, make a plan, check in a session, turn on the weekly email, invite a study partner, install the app, turn on session reminders) that ticks itself off and can be hidden. The demo includes a sample plan for "Conversational Spanish", so trying it shows check-ins, catch-up, the calendar and a streak right away.
- **Overview:** a greeting, summary tiles (total, in progress, completed, overdue), a completion ring, a status breakdown, and the next five deadlines.
- **Board:** three status columns. Drag a card to another column to change its status. If the save fails, the move is rolled back.
- **List:** a sortable table view with a status filter, plus edit and remove actions on each row.
- **Side panel:** add or edit a course, with instant validation, a character counter and a status picker.
- **Undo instead of "are you sure?":** removing a course takes effect immediately, and a toast offers **Undo**.
- **Coach, an AI learning assistant (Claude):**
  - Replies stream in, rendered as Markdown.
  - It sees your course list, so it can answer "what should I focus on this week?" or "which courses are overdue?" with specifics.
  - It can add, update and remove courses from chat. Each change appears as a card with **Undo** and **Open**.
  - You can stop a reply midway, the chat survives page reloads, and there are suggested prompts to start with.
  - A daily allowance keeps costs predictable: 60 messages for signed-in users, 15 for anonymous visitors. The composer shows how many are left, and invites anonymous visitors to sign in for more.
  - It runs through the proxy in [`../coach`](../coach/README.md).
- **Study plans:** import a syllabus (paste it or upload a PDF) and Coach breaks it into modules with hour estimates, or add modules yourself. Pick your study days, session length, time and target date; a live summary shows when you'll finish. Plans export to any calendar as an `.ics` file (one event per session, with reminders), and each course gets a module checklist and progress bar. Scheduling runs in the browser and is deterministic; Claude only proposes the modules.
- **Exams and deadlines:** add one from the course panel or the Calendar (up to 10 per course) and choose how many review sessions (or sessions of work) go before it. They take the last free study days before the date, the soonest exam first, and the course's own sessions move later to make room; a preview shows the review days, the new finish date, reviews that don't fit, and course sessions that would land after the exam. Catch-ups, time off, schedule changes and rebuilds keep reviews before their exam. In the plan, each is a module with a `due` field after the course's own modules, so its sessions get reminders, the focus timer, check-ins, links and notes like any other; it isn't counted in "modules done". They show on the Overview two weeks ahead, in the month view, in the weekly email, in `.ics` exports and the calendar feed, and Coach sees their dates. Partners don't see the dates, only the sessions.
- **Review quizzes:** **Quiz me** (next to each module in the course panel, and on exam reviews wherever they're shown, including the focus timer) asks Coach for 5 multiple-choice questions, with an explanation for each answer. An exam's quiz covers the modules that are done or planned before its date. A quiz uses 1 Coach message: the questions arrive with their answers, and the app does the marking. Module notes are sent only when the learner ticks **Use my notes too**. Quizzes aren't stored: an unfinished one stays in memory until the tab closes, and missed questions can be saved to the module's notes.
- **Links and notes on modules:** each module holds up to 5 links (`http` and `https` only, opened in a new tab) and 2,000 characters of plain-text notes, added from the module list in the course panel. They show on the day's sessions (Overview and Calendar) and in the focus timer, where they can be edited while it runs. They're stored in the plan, within its 64 KB database limit; the editor refuses notes that wouldn't leave room for future check-ins. Rebuilding a plan keeps them for modules with the same title, and says which ones would be lost. They aren't sent to Coach, study partners or calendar feeds.
- **Flexible sessions:** **Move** any open session to another day or time (Calendar, course or Overview); the rest of the plan stays put, and the dialog warns about overlaps and suggests the nearest free time. **Change schedule** in the course panel sets new study days, session length, or a different time for each weekday; when only times change, every session keeps its day. **Time off** on the Calendar adds days without sessions for every course at once: sessions on those days move to the next study days, pushing later ones only as far as needed, with a preview of each course's new finish date. New plans and catch-ups skip time off, and removing it moves sessions back up. All of it can be undone, and shows up in the calendar feed and weekly email. It's stored in the plan itself (`time` on a session, `day_times` and `days_off` on the plan), all optional.
- **Check-ins and catch-up:** mark each study session **Done** or **Skip** (from the Calendar, the course, or the Overview's **Today's study** card; every check-in can be undone). Finishing a module's last session ticks the module. When sessions are missed, the course and the Overview say so, and **Catch up** reschedules the remaining work from today: done sessions stay, missed ones are kept as skipped, and you can add study days or change the session length while a live summary compares the new finish date with your target (and offers to move the target if it's later). Coach can do the same from chat ("I was sick this week, fix my Spanish plan"), with Undo. Skipped sessions drop out of calendar exports and the subscription feed.
- **Session reminders (opt-in, per device):** signed-in users can turn on a notification before each session (when it starts, or about 10, 30 or 60 minutes before), on the Calendar or in their account. It arrives with the app closed, and has **Start** (opens the focus timer) and **Move to tomorrow** (with Undo); tapping the notification itself asks which. It uses Web Push, so on iPhone and iPad it works only once the app is on the Home Screen. The service worker shows the notification and leaves a short-lived note for the app, which makes the change; nothing is in the address, so a link can't move anyone's session. Signing out stops reminders on that device. Where notifications are blocked or not supported, the same switch sends an email before each session instead (one setting per account, with one-click unsubscribe); turning on notifications replaces the emails, so nobody gets both. Sent by the Coach Worker; setup in [coach/README.md](../coach/README.md#session-reminders).
- **Focus timer:** **Start** on any session due today (or missed) opens a full-screen timer with a progress ring, pause and resume, and a soft chime when the planned time is up; it keeps the phone's screen on while it runs. **Finish and check in** marks the session done with the minutes actually studied. Minimized, it stays in the corner and the tab title, and it survives reloads (it's based on timestamps, saved in this browser, and forgotten after 12 hours). Minutes studied show up in this week's progress and in the weekly email.
- **Weekly progress and streaks:** the Overview's **Today's study** card shows this week's sessions done out of planned, with a progress bar, and a streak once you've studied 2 or more weeks in a row (a week counts once any session is done; the week in progress never breaks it). The weekly email opens with last week's tally and the streak.
- **Calendar:** a colour-coded month view of every study session, with a day list and an Upcoming list. Signed-in users can **subscribe once** in Google Calendar, Outlook or Apple Calendar; new and updated plans then appear there automatically. The feed is a private 64-character link that can be reset at any time, and times are sent as UTC from the user's time zone (DST-correct). The plan wizard warns about sessions that overlap another plan and suggests a free time.
- **Weekly check-in email (opt-in):** signed-in users can turn on a Monday-morning email in their account, with the week's study sessions, anything to catch up on, and how each plan is tracking against its target. **Send me a sample** shows what it looks like. Every email has a one-click unsubscribe. Sent by the Coach Worker; setup in [coach/README.md](../coach/README.md#weekly-check-in-email).
- **Accounts with sync:** sign in with a one-time email link or code (no password; the code works on any device, the link in the browser that asked for it) and your courses are stored in your account and synced across devices. You can export your data or delete your account any time, and a new account is offered a copy of your demo courses.
- **Signed out, two data sources switchable at runtime:**
  - **Demo data** (default): sample courses in the visitor's own browser storage. Nothing is sent anywhere, so a public demo needs no server.
  - **Local API** (development builds only, `npm run dev`): the Express API from this project (`npm start` in the parent folder).
- **Built for everyone:** light and dark themes (follows the system, or set it manually), keyboard shortcuts (`N` adds a course, `/` searches), full keyboard support, visible focus states, reduced-motion support, and colour contrast of at least 4.5:1 for text.
- **Feedback:** signed-in users can send an idea, a problem or something they like from the **Feedback** button, optionally with app details (page, version, device and a few counts, previewed before sending). They see their earlier feedback and the developer's replies there, with a dot and a notice when a reply arrives. The owner reads and answers everything in a Feedback inbox on the private Stats page (filter by status, reply, mark Planned, Done or Closed). Messages are stored in the database behind owner-only functions, shown without names or emails, limited to 10 a day per account, and deleted with the account.
- **Usage statistics (private):** `#/stats`, not in the menu, shows the site owner weekly active accounts, sign-ups, sessions checked in over the last 7 days, weekly-email subscribers, Coach messages per day (signed in and anonymous), how often people hit the daily limit, 4-week retention, and an AI cost estimate, with progress toward the two Pro-tier signals (300 weekly active accounts, $50 a month). See [Usage statistics](#usage-statistics).
- **Installable app:** add KeepOnCourse to a phone's home screen or a computer's apps (Chrome, Edge and Android show an **Install app** button; the About page explains Safari's Share → Add to Home Screen). It opens in its own window, and opens even offline: a service worker (`public/sw.js`) keeps the app shell and its hashed assets, but always loads pages from the network first, so an online visit never runs an old version. Open tabs check `version.json` now and then and offer **Reload** when a newer version is deployed. Icons are rendered from the logo with `npm run icons`.
- **About page for learners:** what the app does, how to install it, and how data is handled, in plain words. Architecture and security internals are documented here and in the other READMEs, not on the site.
- **Responsive:** a sidebar on desktop, a bottom tab bar on phones, and a board you can swipe sideways.

## Run it

```bash
cd web
npm install
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173). The app starts in demo mode.

To use the real API instead, start the server in the parent folder:

```bash
npm start
```

Then click **Data source** in the sidebar, choose **Local API**, and click **Test connection**. This option exists only in development (`npm run dev`); the production site doesn't offer it, so its security policy allows no `localhost` connections.

**Accounts** use Supabase (Postgres + Auth). To set up your own project:

1. Create a Supabase project. In **SQL Editor**, run [`supabase/schema.sql`](../supabase/schema.sql) from the repository root.
2. In **Authentication → URL Configuration**, set **Site URL** to your site's address, and add it plus `http://localhost:5173/**` under **Redirect URLs**.
3. Put the project's URL and **publishable** key in `web/.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`). Both are public by design. Never use the service_role/secret key in the web app.

Without these values, the app simply runs without accounts.

**Sign-in emails** for keeponcourse.com are sent through Resend (custom SMTP in Supabase) from `hello@keeponcourse.com`, signed with DKIM and covered by DMARC. The branded template is in [`supabase/email-templates/magic-link.html`](../supabase/email-templates/magic-link.html); paste it into Supabase's **Magic Link** and **Confirm signup** templates. It contains both the link (`{{ .ConfirmationURL }}`, PKCE, so it only works in the browser that asked for it) and the one-time code (`{{ .Token }}`), which the sign-in dialog accepts on any device.

To use **Coach**, start its proxy too (see [coach/README.md](../coach/README.md)). In development, the app expects it at `http://localhost:8787` (`.env.development`). For the published site, set `VITE_COACH_URL` in `.env.production` to your deployed Worker URL. If it's empty, the site still works, and the Coach page explains that it isn't connected.

## Deploy

The site runs on Cloudflare as a static-assets Worker (`wrangler.jsonc`), on the custom domains `keeponcourse.com` and `www.keeponcourse.com`; Cloudflare manages their DNS records and HTTPS certificates. The build also writes `dist/_headers`, so the security policy is sent as real HTTP headers (CSP with `frame-ancestors`, HSTS, permissions policy) and fingerprinted assets are cached for a year.

```bash
npm run deploy   # build + wrangler deploy
```

Normally you don't deploy by hand: every push to `main` deploys from GitHub Actions once all checks pass, browser tests included (see [Deploys](../README.md#deploys)). `npm run deploy` also runs the unit tests before building. The old GitHub Pages address redirects here.

## Tests

```bash
npm test                          # unit tests (Vitest): validation, dates, study plans, .ics export, Markdown, demo storage, Coach's tools
npx playwright install chromium   # once, for the browser tests
npm run test:e2e                  # browser tests (Playwright) against the production build
```

The browser tests run on desktop and phone sizes with Coach and Supabase blocked, so they never touch live services. They fail on any script error or Content Security Policy violation. To use an installed browser instead of Playwright's, set `PW_CHANNEL=msedge` or `PW_CHANNEL=chrome`.

## Build

```bash
npm run build     # type-check + production build into dist/
npm run preview   # serve dist/ locally to check it
```

`dist/` is a static site that uses relative paths, so it works from any sub-path, such as `https://<user>.github.io/keeponcourse/`.

## How it's built

```
src/
  main.ts              entry point
  shell.ts             sidebar, routing (#/, #/courses, #/about), keyboard shortcuts
  app.ts               app state + actions (load, create, update, move, remove, restore)
  types.ts             Course model, shared with the API's JSON shape
  validation.ts        same rules as the API (lengths, real dates, status values)
  dates.ts             "Due in 5 days" / "3 days overdue" wording, local dates
  account.ts           email-link sign-in (Supabase Auth, PKCE), loads the library on demand
  coach/
    session.ts         conversation state, streaming client, request → tool → request loop
    tools.ts           runs Coach's tool calls against the data source; Undo
    markdown.ts        safe Markdown → DOM renderer for replies
  data/
    store.ts           CourseStore interface, settings, localhost-only URL check
    demoStore.ts       localStorage implementation, seeded and sanitized
    apiStore.ts        fetch implementation for the Express API
    accountStore.ts    Supabase implementation for signed-in users
    seed.ts            sample courses, dated relative to today
  ui/                  DOM helper, icons, toasts, panel, dialogs, theme
  views/               overview, courses (board + list), coach, about
  styles.css           design tokens + components, light and dark
  coach.css            chat UI
```

All three data sources (demo, local API, account) implement the same `CourseStore` interface, so the UI never needs to know which one it's using.

## Usage statistics

The Stats page (`https://keeponcourse.com/#/stats`) shows totals only, never names, emails, course content or chats, and only to accounts listed in the database:

1. Re-run [`supabase/schema.sql`](../supabase/schema.sql) in the Supabase **SQL Editor** (it adds the statistics functions and token columns).
2. Sign in to KeepOnCourse once with your own email, then add your account as a viewer in the SQL Editor:

   ```sql
   insert into public.stats_viewers (user_id)
   select id from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```

Where the numbers come from:

- **Accounts:** the database function `app_stats()`. "Active" means the account used Coach, or added or changed a course, that day. Demo-mode visitors keep everything in their browser, so they aren't counted.
- **Anonymous Coach use:** per-visitor counters in Workers KV (a hash, kept two days), added up into daily totals by a daily cron job in the Coach Worker.
- **AI cost:** the Coach Worker records the tokens of each signed-in reply; the page prices them for the configured model and applies the average to all messages. The exact charges are in the Anthropic Console, where you can also set a monthly spend limit.
- **Visitors (optional):** set `VITE_CF_ANALYTICS_TOKEN` to a [Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/) site token to count page visits without cookies. The build then adds Cloudflare's beacon and allows it in the security policy, and the privacy policy mentions it. When it's empty, nothing is added.

## Security notes

- **Strict Content Security Policy** in the production build. Only this site's own scripts, styles and fonts load: no inline scripts, no CDNs, and the Inter font is self-hosted. The one optional exception is Cloudflare's Web Analytics beacon, allowed only when `VITE_CF_ANALYTICS_TOKEN` is set. Network calls are limited to the app itself, the Coach proxy and the Supabase project (plus `localhost` in development, for the Local API), whose origins are added from `VITE_COACH_URL` and `VITE_SUPABASE_URL` at build time.
- **Accounts are isolated by the database.** Row-level security means a signed-in user can only read and change their own courses; anonymous requests are refused outright. Column grants stop the app from writing ids, owners or timestamps, and the database repeats the app's validation, plus a 500-course cap. Sign-in links use the PKCE flow, so no tokens appear in the URL.
- **Coach output is untrusted.** Tool calls are validated with the course form's rules before they're applied, and every change can be undone. Replies go through a Markdown renderer that builds DOM nodes and allows only `http(s)` links. The Coach proxy's own protections are listed in [coach/README.md](../coach/README.md#security).
- **No `innerHTML`.** Every element is built with `document.createElement`, and all user text goes in as text nodes. That rules out stored XSS by design, not by remembering to escape.
- **Validation on both sides.** The browser validates for instant feedback, and the API validates again with the same rules.
- **Local API only in development, and restricted to localhost**, so the production app can't be pointed at any other server.
- **Untrusted storage is sanitized.** Demo data read from localStorage is checked field by field, and anything malformed is dropped.

