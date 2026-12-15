import type { Account } from "./account";
import { readJSON, writeJSON, writeString } from "./data/storage";
import { isInstalled } from "./install";

/**
 * Session reminders: a notification shortly before each study session, per
 * browser. The browser's push service delivers them, so they arrive with the
 * app closed; the Coach Worker sends them (coach/src/reminders.ts) and the
 * service worker shows them (public/sw.js).
 *
 * The setting belongs to one person in one browser: signing out stops
 * reminders there, and signing back in as the same person resumes them.
 */

export const LEADS = [
  { minutes: 0, label: "When it starts" },
  { minutes: 10, label: "About 10 minutes before" },
  { minutes: 30, label: "About 30 minutes before" },
  { minutes: 60, label: "About an hour before" },
] as const;
export const DEFAULT_LEAD = 10;

export type ReminderStatus =
  /** Nobody signed in, or not checked yet */
  | "idle"
  | "loading"
  | "off"
  | "on"
  /** iPhone and iPad only allow notifications for apps on the Home Screen */
  | "install"
  /** The person blocked notifications for this site */
  | "denied"
  | "unsupported"
  /** Reminders aren't set up on the server */
  | "unavailable"
  | "error";

export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
  lead: number;
  timezone: string;
}

/** The server side: Coach's routes. */
export interface ReminderServer {
  /** The public key to subscribe with, or null when reminders aren't set up */
  key(): Promise<string | null>;
  test(endpoint: string): Promise<void>;
}

const CHOICE_KEY = "koc.reminders";
/** Who turned reminders on in this browser, to resume them after signing back in */
interface Choice {
  user: string;
  lead: number;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** iPhone, iPod, iPad (which calls itself a Mac, but has a touch screen) */
export function isAppleMobile(nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): boolean {
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

const canNotify = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export function toBase64Url(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The app's service worker, once it's running; null if it isn't (development, or blocked). */
function registration(waitMs = 5000): Promise<ServiceWorkerRegistration | null> {
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs))]);
}

export class Reminders {
  status: ReminderStatus = "idle";
  lead: number = DEFAULT_LEAD;
  busy = false;
  private key: string | null = null;
  private user: string | null = null;
  private seq = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly account: Account,
    private readonly server: ReminderServer,
  ) {
    account.subscribe(() => this.onAccount());
    this.onAccount();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Checks this browser's setting, the first time something needs it. */
  ensure(): void {
    if (this.status === "idle" && this.user) void this.load();
  }

  async load(): Promise<void> {
    const user = this.user;
    if (!user) return;
    const seq = ++this.seq;
    this.set("loading");
    const status = await this.check(user).catch((): ReminderStatus => "error");
    if (seq === this.seq) this.set(status);
  }

  private async check(user: string): Promise<ReminderStatus> {
    this.key = await this.server.key();
    if (!this.key) return "unavailable";
    if (isAppleMobile() && !isInstalled()) return "install";
    if (!canNotify()) return "unsupported";
    if (Notification.permission === "denied") return "denied";
    const worker = await registration();
    if (!worker) return "unsupported";

    const subscription = await worker.pushManager.getSubscription();
    const saved = subscription && this.matchesKey(subscription) ? await this.account.pushDevice(subscription.endpoint) : null;
    if (user !== this.user) return "idle"; // signed out meanwhile
    if (saved) {
      this.lead = saved.lead;
      // Travelling: session times follow the place you're in
      if (saved.timezone !== timeZone()) await this.register(worker, saved.lead);
      return "on";
    }
    // On for this person here before, but the subscription lapsed or they signed out in between
    const choice = readJSON<Choice | null>(CHOICE_KEY, null);
    if (choice?.user === user && Notification.permission === "granted") {
      this.lead = LEADS.some((l) => l.minutes === choice.lead) ? choice.lead : DEFAULT_LEAD;
      await this.register(worker, this.lead);
      return "on";
    }
    return "off";
  }

  /** Turns reminders on. Call straight from a tap: browsers only ask for permission then. */
  async turnOn(): Promise<void> {
    if (this.busy || !this.user || !this.key) return;
    await this.run(async () => {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        this.set(permission === "denied" ? "denied" : "off");
        return;
      }
      const worker = await registration();
      if (!worker) throw new Error("KeepOnCourse is still getting ready in this browser. Reload the page and try again.");
      await this.register(worker, this.lead);
      this.set("on");
    });
  }

  async turnOff(): Promise<void> {
    if (this.busy) return;
    await this.run(async () => {
      writeString(CHOICE_KEY, null);
      await this.unregister();
      this.set("off");
    });
  }

  async setLead(minutes: number): Promise<void> {
    if (this.busy || this.status !== "on") return;
    const before = this.lead;
    this.lead = minutes;
    await this.run(async () => {
      try {
        const worker = await registration();
        if (!worker) throw new Error("Couldn't save that. Reload the page and try again.");
        await this.register(worker, minutes);
      } catch (error) {
        this.lead = before;
        throw error;
      }
    });
  }

  async sendTest(): Promise<void> {
    const subscription = await (await registration())?.pushManager.getSubscription();
    if (!subscription) throw new Error("Reminders are off in this browser. Turn them on first.");
    await this.server.test(subscription.endpoint);
  }

  /** Before signing out: the next person here mustn't get this person's reminders. Never blocks signing out. */
  async pause(): Promise<void> {
    if (!canNotify()) return;
    try {
      await this.unregister(1000);
    } catch {
      // Offline, for example; signing out still goes ahead
    }
  }

  private async register(worker: ServiceWorkerRegistration, lead: number): Promise<void> {
    const user = this.user;
    if (!user) return;
    let subscription = await worker.pushManager.getSubscription();
    if (subscription && !this.matchesKey(subscription)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    try {
      subscription ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.key! });
    } catch {
      throw new Error("This browser couldn't turn on notifications. Check that they're allowed in its settings, then try again.");
    }
    const { p256dh, auth } = subscription.toJSON().keys ?? {};
    if (!p256dh || !auth) throw new Error("This browser's notifications aren't supported.");
    await this.account.savePushDevice({ endpoint: subscription.endpoint, p256dh, auth, lead, timezone: timeZone() });
    writeJSON(CHOICE_KEY, { user, lead } satisfies Choice);
  }

  private async unregister(waitMs?: number): Promise<void> {
    const subscription = await (await registration(waitMs))?.pushManager.getSubscription();
    if (!subscription) return;
    // Both, even if one fails: either is enough to stop reminders
    const results = await Promise.allSettled([this.account.deletePushDevice(subscription.endpoint), subscription.unsubscribe()]);
    if (results.every((r) => r.status === "rejected")) throw new Error("Couldn't turn reminders off. Please try again.");
  }

  private matchesKey(subscription: PushSubscription): boolean {
    const used = subscription.options.applicationServerKey;
    return !used || toBase64Url(used) === this.key;
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.emit();
    try {
      await action();
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  private onAccount(): void {
    const state = this.account.state;
    const user = state.status === "signed-in" ? state.userId : null;
    if (user === this.user) return;
    this.user = user;
    this.seq++;
    this.lead = DEFAULT_LEAD;
    this.set("idle");
    // Already allowed here: keep the subscription and time zone current. Otherwise wait until someone looks.
    if (user && canNotify() && Notification.permission === "granted") void this.load();
  }

  private set(status: ReminderStatus): void {
    this.status = status;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
