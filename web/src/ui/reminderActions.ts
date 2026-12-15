import { errorMessage, type App } from "../app";
import { formatDay, formatTime, todayISO } from "../dates";
import { isOpen, sessionTime, type PlanSession, type StudyPlan } from "../plan";
import type { Course } from "../types";
import { h, setChildren } from "./dom";
import { startFocus } from "./focusTimer";
import { icon } from "./icons";
import { moveToTomorrow, openMoveSession } from "./moveSession";
import { toast } from "./toast";

/**
 * What happens after someone taps a session reminder. The service worker
 * can't change a plan itself (it isn't signed in), so it leaves a note in a
 * cache and opens the app, which does it here. The note isn't part of the
 * address, so a link from elsewhere can't trigger anything.
 *
 * Start opens the focus timer, Move to tomorrow moves the session (with
 * Undo), and tapping the notification itself asks which: not every phone or
 * computer shows buttons on notifications.
 */

/** Both names are shared with public/sw.js */
const ACTIONS_CACHE = "koc-reminder-action";
const NOTE = "./reminder-action";
/** Older notes are dropped: nobody expects a tap from this morning to move a session now */
const FRESH_MS = 5 * 60 * 1000;
const WAIT_MS = 30_000;
/** A page open longer than this may have missed changes made on another device */
const STALE_MS = 15_000;

export interface ReminderNote {
  action: "open" | "start" | "tomorrow";
  course_id: number;
  date: string;
  time: string;
  module: number;
  at: number;
}

export function parseNote(value: unknown, now = Date.now()): ReminderNote | null {
  const n = value as Partial<ReminderNote> | null;
  if (!n || typeof n !== "object") return null;
  if (!(n.action === "open" || n.action === "start" || n.action === "tomorrow")) return null;
  if (!Number.isInteger(n.course_id) || !Number.isInteger(n.module) || typeof n.date !== "string" || typeof n.time !== "string") return null;
  if (typeof n.at !== "number" || Math.abs(now - n.at) > FRESH_MS) return null;
  return n as ReminderNote;
}

/** The session a reminder was about, if it's still where it was and still to do. */
export function findReminded(courses: Course[], note: Pick<ReminderNote, "course_id" | "date" | "time" | "module">): { course: Course; plan: StudyPlan; session: PlanSession } | null {
  const course = courses.find((c) => c.id === note.course_id);
  const plan = course?.plan;
  if (!course || !plan) return null;
  const session = plan.sessions.find((s) => s.date === note.date && s.module === note.module && sessionTime(plan, s) === note.time && isOpen(plan, s));
  return session ? { course, plan, session } : null;
}

async function takeNote(): Promise<ReminderNote | null> {
  if (!("caches" in window)) return null;
  try {
    const cache = await caches.open(ACTIONS_CACHE);
    const response = await cache.match(NOTE);
    // Only whoever deletes the note acts on it, so two open tabs don't both move the session
    if (!response || !(await cache.delete(NOTE))) return null;
    return parseNote(await response.json());
  } catch {
    return null;
  }
}

/** Waits until the signed-in person's courses are loaded; false if that doesn't happen. */
function coursesReady(app: App): Promise<boolean> {
  const state = (): boolean | null => {
    const account = app.account.state.status;
    if (account === "signed-out" || account === "disabled") return false;
    if (account !== "signed-in" || app.store.kind !== "account" || app.loadState === "loading") return null;
    return app.loadState === "ready";
  };
  return new Promise((resolve) => {
    const stops: (() => void)[] = [];
    const settle = (value: boolean) => {
      stops.forEach((stop) => stop());
      resolve(value);
    };
    const check = () => {
      const now = state();
      if (now !== null) settle(now);
    };
    const first = state();
    if (first !== null) return resolve(first);
    const timer = setTimeout(() => settle(false), WAIT_MS);
    stops.push(app.subscribe(check), app.account.subscribe(check), () => clearTimeout(timer));
  });
}

export function initReminderActions(app: App): void {
  const dialog = createDueDialog(app);
  document.body.append(dialog.el);
  const opened = Date.now();

  async function run() {
    const note = await takeNote();
    if (!note) return;
    // Moving a session saves the whole plan, so start from the newest one
    if (Date.now() - opened > STALE_MS && app.account.signedIn && app.loadState === "ready") await app.load();
    if (!(await coursesReady(app))) {
      toast(app.account.signedIn ? "Couldn't load your courses, so nothing was changed. Check your connection and try again." : "Sign in to open your study session.", { tone: "error" });
      return;
    }
    const found = findReminded(app.courses, note);
    if (!found) {
      toast("That session has already been checked in or moved.");
      return;
    }
    if (note.action === "start") startFocus(found.course, found.session);
    else if (note.action === "tomorrow") await moveToTomorrow(app, found.course, found.session);
    else dialog.open(found.course, found.plan, found.session);
  }

  const start = () => void run().catch((error) => toast(errorMessage(error), { tone: "error" }));
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if ((event.data as { type?: unknown } | null)?.type === "koc-reminder") start();
  });
  // In case the message arrived while the app was asleep
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") start();
  });
  start();
}

/** "Time to study": opened by tapping the notification itself. */
function createDueDialog(app: App) {
  const title = h("h2", { attrs: { id: "due-title" } });
  const body = h("div", { class: "modal-body due-session" });
  const dialog: HTMLDialogElement = h(
    "dialog",
    {
      class: "modal",
      attrs: { "aria-labelledby": "due-title" },
      on: {
        click: (event) => {
          if (event.target === dialog) dialog.close();
        },
      },
    },
    h(
      "div",
      { class: "modal-form" },
      h("header", { class: "modal-head" }, title, h("button", { class: "icon-btn", attrs: { type: "button", "aria-label": "Close" }, on: { click: () => dialog.close() } }, icon("x", 18))),
      body,
    ),
  );
  const choice = (label: string, iconName: "play" | "calendar" | "clock", style: string, run: () => void) =>
    h(
      "button",
      {
        class: `btn ${style}`,
        attrs: { type: "button" },
        on: {
          click: () => {
            dialog.close();
            run();
          },
        },
      },
      icon(iconName, 17),
      h("span", {}, label),
    );

  function open(course: Course, plan: StudyPlan, session: PlanSession) {
    const today = session.date === todayISO();
    title.textContent = today ? "Time to study" : "Your study session";
    setChildren(
      body,
      h(
        "p",
        { class: "move-what" },
        h("strong", {}, plan.modules[session.module].title),
        h("span", { class: "muted" }, `${course.name} · ${today ? "today" : formatDay(session.date)}, ${formatTime(sessionTime(plan, session))} · ${session.minutes} min`),
      ),
      choice("Start", "play", "btn-primary", () => startFocus(course, session)),
      choice("Move to tomorrow", "calendar", "btn-secondary", () => void moveToTomorrow(app, course, session)),
      choice("Pick another time", "clock", "btn-ghost", () => openMoveSession(course, session)),
    );
    if (!dialog.open) dialog.showModal();
  }
  return { el: dialog, open };
}
