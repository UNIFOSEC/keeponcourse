import type { BrowserContext, CDPSession, Worker } from "@playwright/test";
import { expect, test, type Page } from "./fixtures";

/**
 * Session reminders, signed in with a stand-in account: turning them on, then
 * a real push message through the real service worker, and what its buttons
 * do. Only the browser's push service is faked (tests can't register with it).
 */
// Full Chromium: Playwright's default "headless shell" can't show notifications
test.use({ serviceWorkers: "allow", channel: process.env.PW_CHANNEL || "chromium" });

const USER = "00000000-0000-4000-8000-000000000001";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/test-endpoint";
// Public keys only (from the example in RFC 8291); nothing secret
const SERVER_KEY = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";

const iso = (offset: number) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
};

interface Backend {
  rpc: { name: string; body: Record<string, unknown> }[];
  course: { plan: { sessions: { date: string; time?: string; module: number }[] } };
  setUp: boolean;
}

async function signedIn(context: BrowserContext, page: Page, { setUp = true } = {}): Promise<Backend> {
  const course = {
    id: 7,
    name: "Piano basics",
    description: "Learn piano",
    target_date: iso(40),
    status: "In Progress",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: null,
    plan: {
      version: 1,
      days: [1],
      session_minutes: 45,
      start_time: "23:58",
      start_date: iso(0),
      modules: [{ title: "Scales", summary: "", hours: 2, done: false }],
      sessions: [
        { date: iso(0), minutes: 45, module: 0 },
        { date: iso(7), minutes: 45, module: 0 },
      ],
    },
  };
  const backend: Backend = { rpc: [], course, setUp };
  let device: { lead_minutes: number; timezone: string } | null = null;
  let email: { lead_minutes: number; timezone: string } | null = null;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" };
  await context.route(/workers\.dev|supabase\.co/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (url.pathname === "/reminders/email-test") return reply({ ok: true, to: "learner@example.com" });
    if (url.pathname === "/push/key") return setUp ? reply({ key: SERVER_KEY, email: true }) : reply({ error: "no" }, 503);
    if (url.pathname === "/push/test") return reply({ ok: true });
    if (url.pathname.endsWith("/courses")) {
      if (request.method() === "PATCH") Object.assign(course, request.postDataJSON());
      return reply(request.method() === "PATCH" ? course : [course]);
    }
    const name = /\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
    if (name) {
      const body = request.postDataJSON() ?? {};
      backend.rpc.push({ name, body });
      if (name === "save_push_device") device = { lead_minutes: body.lead, timezone: body.tz };
      if (name === "delete_push_device") device = null;
      if (name === "set_reminder_email") email = body.enabled ? { lead_minutes: body.lead, timezone: body.tz } : null;
      return reply(name === "my_push_device" ? device : name === "my_reminder_email" ? email : name === "my_weekly_checkin" ? false : null);
    }
    if (url.pathname.endsWith("/logout")) return reply({});
    return route.abort();
  });
  await page.addInitScript(
    ({ user, endpoint }) => {
      if (!sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        localStorage.setItem("koc.visited", "1");
        const expires_at = Math.floor(Date.now() / 1000) + 36_000;
        localStorage.setItem("koc.auth", JSON.stringify({ access_token: "test.test.test", refresh_token: "test", token_type: "bearer", expires_in: 36_000, expires_at, user: { id: user, email: "learner@example.com", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" } }));
      }
      // The browser's push service
      let key: ArrayBuffer | null = null;
      const subscription = {
        endpoint,
        options: { get applicationServerKey() { return key; } },
        toJSON: () => ({ endpoint, keys: { p256dh: "p".repeat(87), auth: "a".repeat(22) } }),
        unsubscribe: async () => (sessionStorage.removeItem("push"), true),
      };
      const load = () => {
        const saved = sessionStorage.getItem("push");
        key = saved ? Uint8Array.from(atob(saved.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)).buffer : null;
        return saved ? (subscription as unknown as PushSubscription) : null;
      };
      PushManager.prototype.getSubscription = async () => load();
      PushManager.prototype.subscribe = async (options) => {
        sessionStorage.setItem("push", String(options?.applicationServerKey));
        return load()!;
      };
    },
    { user: USER, endpoint: ENDPOINT },
  );
  return backend;
}

/** Delivers a push message to the service worker, as the browser would. */
async function push(context: BrowserContext, page: Page, message: unknown): Promise<Worker> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const cdp: CDPSession = await context.newCDPSession(page);
  const registrationId = await new Promise<string>((resolve) => {
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const r = registrations.find((x) => !x.isDeleted);
      if (r) resolve(r.registrationId);
    });
    void cdp.send("ServiceWorker.enable");
  });
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(page.url()).origin, registrationId, data: JSON.stringify(message) });
  return worker;
}

const shown = (worker: Worker) =>
  worker.evaluate(async () => {
    const self = globalThis as unknown as { registration: ServiceWorkerRegistration };
    return (await self.registration.getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, actions: (n as unknown as { actions: { title: string }[] }).actions.map((a) => a.title) }));
  });

/** Taps the notification ("") or one of its buttons. */
const tap = (worker: Worker, action: string) =>
  worker.evaluate(async (action) => {
    const self = globalThis as unknown as { registration: ServiceWorkerRegistration; dispatchEvent(e: Event): boolean };
    const [notification] = await self.registration.getNotifications();
    const Click = (globalThis as unknown as { NotificationEvent: new (type: string, init: object) => Event }).NotificationEvent;
    self.dispatchEvent(new Click("notificationclick", { notification, action }));
  }, action);

async function openWithWorker(page: Page, hash = "#/") {
  await page.goto(`./${hash}`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 15_000 });
  await expect(page.getByText("Scales").first()).toBeVisible();
}

const session = () => ({ type: "session", course_id: 7, course: "Piano basics", title: "Scales", module: 0, date: iso(0), time: "23:58", minutes: 45 });

test("turns reminders on, changes them, and stops them on sign-out", async ({ page, context }) => {
  await context.grantPermissions(["notifications"]);
  const backend = await signedIn(context, page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openWithWorker(page, "#/calendar");

  const toggle = page.getByRole("checkbox", { name: /Session reminders/ });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(page.getByText("Session reminders are on for this device.")).toBeVisible();
  await expect(toggle).toBeChecked();
  const saves = () => backend.rpc.filter((c) => c.name === "save_push_device").map((c) => c.body);
  expect(saves()).toEqual([{ push_endpoint: ENDPOINT, push_p256dh: "p".repeat(87), push_auth: "a".repeat(22), lead: 10, tz: "America/New_York" }]);

  await page.getByLabel("Remind me").selectOption({ label: "About 30 minutes before" });
  await expect.poll(() => saves().at(-1)?.lead).toBe(30);
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText(/Test sent/)).toBeVisible();

  // Remembered after a reload
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(page.getByLabel("Remind me")).toHaveValue("30");

  // Signing out stops them in this browser
  await page.getByRole("button", { name: /Signed in as/ }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
  expect(backend.rpc.filter((c) => c.name === "delete_push_device")).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.getItem("push"))).toBeNull();
  expect(errors).toEqual([]);
});

test("uses email when notifications are blocked, without asking for anything", async ({ page, context }) => {
  const backend = await signedIn(context, page);
  await page.addInitScript(() => Object.defineProperty(Notification, "permission", { get: () => "denied" }));
  await openWithWorker(page, "#/calendar");
  const toggle = page.getByRole("checkbox", { name: /Session reminders/ });
  await expect(toggle).toBeEnabled();
  await expect(page.getByText(/An email before each study session, because notifications are blocked/)).toBeVisible();
  await toggle.click();
  await expect(page.getByText("Session reminders are on. They'll come by email.")).toBeVisible();
  await expect(toggle).toBeChecked();
  expect(backend.rpc.filter((c) => c.name === "set_reminder_email").map((c) => c.body)).toEqual([{ enabled: true, lead: 10, tz: "America/New_York" }]);
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText(/Test sent to learner@example.com/)).toBeVisible();
  await page.reload();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(page.getByText("Session reminders are off.")).toBeVisible();
  await expect(toggle).not.toBeChecked();
});

test("a reminder shows the session, and Move to tomorrow moves it", async ({ page, context }) => {
  await context.grantPermissions(["notifications"]);
  const backend = await signedIn(context, page);
  await openWithWorker(page);
  const worker = await push(context, page, session());
  await expect.poll(() => shown(worker)).toHaveLength(1);
  const [note] = await shown(worker);
  expect(note).toMatchObject({ title: "Scales", actions: ["Start", "Move to tomorrow"] });
  expect(note.body).toMatch(/^Piano basics · start(s|ed) at 11:58\sPM · 45 min$/);

  await tap(worker, "tomorrow");
  await expect(page.getByText(/Session moved to/)).toBeVisible();
  expect(backend.course.plan.sessions[0].date).toBe(iso(1));
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => backend.course.plan.sessions[0].date).toBe(iso(0));
});

test("Start opens the focus timer, and tapping the reminder itself asks", async ({ page, context }) => {
  await context.grantPermissions(["notifications"]);
  await signedIn(context, page);
  await openWithWorker(page);
  let worker = await push(context, page, session());
  await expect.poll(() => shown(worker)).toHaveLength(1);
  await tap(worker, "");
  const due = page.getByRole("dialog", { name: "Time to study" });
  await expect(due).toContainText("Piano basics · today, 11:58");
  await page.keyboard.press("Escape");
  await expect.poll(() => shown(worker)).toHaveLength(0);

  worker = await push(context, page, session());
  await expect.poll(() => shown(worker)).toHaveLength(1);
  await tap(worker, "start");
  await expect(page.getByRole("dialog", { name: "Scales" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish and check in" })).toBeVisible();
});

test("stays out of sight until reminders are set up on the server", async ({ page, context }) => {
  await signedIn(context, page, { setUp: false });
  await openWithWorker(page, "#/calendar");
  await expect(page.getByRole("heading", { name: "Upcoming" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Session reminders")).toHaveCount(0);
});
