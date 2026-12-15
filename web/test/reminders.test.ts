// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, AccountState } from "../src/account";
import type { StudyPlan } from "../src/plan";
import { isAppleMobile, Reminders, toBase64Url } from "../src/reminders";
import type { Course } from "../src/types";
import { findReminded, parseNote } from "../src/ui/reminderActions";
import { createReminderSettings } from "../src/ui/reminderSettings";

const KEY = toBase64Url(new Uint8Array(65).fill(4).buffer);
const OLD_KEY = toBase64Url(new Uint8Array(65).fill(5).buffer);
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const flush = () => new Promise((r) => setTimeout(r, 0));

/** A browser with a push service, and an account that remembers devices. */
function setup({ permission = "default", answer = "granted", serverKey = KEY as string | null, user = "u1" as string | null } = {}) {
  let subscription: { endpoint: string; key: string } | null = null;
  let n = 0;
  const wrap = (s: { endpoint: string; key: string }) => ({
    endpoint: s.endpoint,
    options: { applicationServerKey: Uint8Array.from(atob(s.key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)).buffer },
    toJSON: () => ({ keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => ((subscription = null), true),
  });
  const pushManager = {
    getSubscription: async () => subscription && wrap(subscription),
    subscribe: vi.fn(async ({ applicationServerKey }: { applicationServerKey: string }) => wrap((subscription = { endpoint: `https://push/${++n}`, key: applicationServerKey }))),
  };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { ready: Promise.resolve({ pushManager }) } });
  vi.stubGlobal("PushManager", class {});
  const notification = { permission, requestPermission: vi.fn(async () => (notification.permission = answer)) };
  vi.stubGlobal("Notification", notification);

  const devices = new Map<string, { lead: number; timezone: string }>();
  const listeners = new Set<() => void>();
  const account = {
    state: (user ? { status: "signed-in", userId: user, email: "a@x.test" } : { status: "signed-out" }) as AccountState,
    subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)),
    pushDevice: vi.fn(async (endpoint: string) => devices.get(endpoint) ?? null),
    savePushDevice: vi.fn(async (d: { endpoint: string; lead: number; timezone: string }) => void devices.set(d.endpoint, { lead: d.lead, timezone: d.timezone })),
    deletePushDevice: vi.fn(async (endpoint: string) => void devices.delete(endpoint)),
  };
  const signIn = (id: string | null) => {
    account.state = id ? { status: "signed-in", userId: id, email: "a@x.test" } : { status: "signed-out" };
    listeners.forEach((fn) => fn());
  };
  const server = { key: vi.fn(async () => serverKey), test: vi.fn(async () => {}) };
  const make = () => new Reminders(account as unknown as Account, server);
  return { make, account, devices, server, notification, pushManager, signIn, browser: { get: () => subscription, set: (s: typeof subscription) => (subscription = s) } };
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("Reminders", () => {
  it("asks for nothing until someone looks, and for permission only when turned on", async () => {
    const t = setup();
    const r = t.make();
    await flush();
    expect(r.status).toBe("idle");
    expect(t.server.key).not.toHaveBeenCalled();
    r.ensure();
    await flush();
    expect(r.status).toBe("off");
    expect(t.notification.requestPermission).not.toHaveBeenCalled();
    await r.turnOn();
    expect(r.status).toBe("on");
    expect([...t.devices.values()]).toEqual([{ lead: 10, timezone: ZONE }]);
    await r.turnOff();
    expect(r.status).toBe("off");
    expect(t.devices.size).toBe(0);
    expect(t.browser.get()).toBeNull();
  });

  it("says so when notifications are blocked, or not set up on the server", async () => {
    const t = setup({ answer: "denied" });
    const r = t.make();
    await r.load();
    await r.turnOn();
    expect(r.status).toBe("denied");
    expect(t.devices.size).toBe(0);

    const off = setup({ serverKey: null }).make();
    await off.load();
    expect(off.status).toBe("unavailable");
  });

  it("stops at sign-out, resumes for the same person, and never for someone else", async () => {
    const t = setup();
    const r = t.make();
    await r.load();
    await r.turnOn();
    await r.setLead(30);
    await r.pause();
    expect(t.devices.size).toBe(0);
    t.signIn(null);

    t.signIn("u2");
    await flush();
    expect(r.status).toBe("off");
    expect(t.devices.size).toBe(0);

    t.signIn(null);
    t.signIn("u1");
    await flush();
    expect(r.status).toBe("on");
    expect([...t.devices.values()][0].lead).toBe(30);
  });

  it("signs out even when the server can't be reached", async () => {
    const t = setup();
    const r = t.make();
    await r.load();
    await r.turnOn();
    t.account.deletePushDevice.mockRejectedValue(new Error("offline"));
    await expect(r.pause()).resolves.toBeUndefined();
    expect(t.browser.get()).toBeNull();
  });

  it("follows the person's time zone, and renews a subscription made with an old key", async () => {
    const t = setup({ permission: "granted", user: null });
    t.browser.set({ endpoint: "https://push/here", key: KEY });
    t.devices.set("https://push/here", { lead: 60, timezone: "Asia/Tokyo" });
    const r = t.make();
    t.signIn("u1");
    await flush();
    expect(r.status).toBe("on");
    expect(t.devices.get("https://push/here")).toEqual({ lead: 60, timezone: ZONE });

    t.signIn(null);
    t.browser.set({ endpoint: "https://push/here", key: OLD_KEY });
    t.signIn("u1");
    await flush();
    expect(r.status).toBe("on");
    expect(t.browser.get()?.key).toBe(KEY);
    expect(t.browser.get()?.endpoint).not.toBe("https://push/here");
  });

  it("puts the choice back when saving a new lead time fails", async () => {
    const t = setup();
    const r = t.make();
    await r.load();
    await r.turnOn();
    t.account.savePushDevice.mockRejectedValueOnce(new Error("nope"));
    await expect(r.setLead(60)).rejects.toThrow("nope");
    expect(r.lead).toBe(10);
    expect(r.busy).toBe(false);
  });

  it("knows iPhones and iPads, which need the app on the Home Screen", () => {
    expect(isAppleMobile({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", maxTouchPoints: 5 })).toBe(true);
    expect(isAppleMobile({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe(true); // iPad
    expect(isAppleMobile({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe(false);
    expect(isAppleMobile({ userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel 10)", maxTouchPoints: 5 })).toBe(false);
  });
});

describe("the reminders setting", () => {
  it("explains the Home Screen step on iPhone and can't be switched there", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)");
    const r = setup().make();
    const { el, show } = createReminderSettings(r, "x");
    expect(el.hidden).toBe(true);
    show();
    await flush();
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain("Add to Home Screen");
    expect(el.querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
    vi.restoreAllMocks();
  });

  it("stays hidden when the server isn't set up", async () => {
    const { el, show } = createReminderSettings(setup({ serverKey: null }).make(), "x");
    show();
    await flush();
    expect(el.hidden).toBe(true);
  });
});

describe("tapped reminders", () => {
  const now = Date.now();
  const note = { action: "tomorrow", course_id: 1, date: "2026-12-16", time: "07:30", module: 0, at: now };
  const plan = {
    version: 1, days: [3], session_minutes: 60, start_time: "19:00", day_times: { "3": "07:30" }, start_date: "2026-12-01",
    modules: [{ title: "A", summary: "", hours: 1, done: false }],
    sessions: [{ date: "2026-12-16", minutes: 60, module: 0 }],
  } as StudyPlan;
  const course = (p: StudyPlan) => ({ id: 1, name: "C", plan: p }) as Course;

  it("ignores old, odd or incomplete notes", () => {
    expect(parseNote(note, now)).toEqual(note);
    expect(parseNote({ ...note, at: now - 6 * 60_000 }, now)).toBeNull();
    expect(parseNote({ ...note, action: "delete" }, now)).toBeNull();
    expect(parseNote({ ...note, course_id: "1" }, now)).toBeNull();
    expect(parseNote(null, now)).toBeNull();
  });

  it("finds the session by its effective time, and not once it's moved or checked in", () => {
    expect(findReminded([course(plan)], parseNote(note, now)!)?.session).toBe(plan.sessions[0]);
    expect(findReminded([course({ ...plan, sessions: [{ ...plan.sessions[0], status: "done" }] })], parseNote(note, now)!)).toBeNull();
    expect(findReminded([course({ ...plan, sessions: [{ ...plan.sessions[0], time: "20:00" }] })], parseNote(note, now)!)).toBeNull();
    expect(findReminded([], parseNote(note, now)!)).toBeNull();
  });
});
