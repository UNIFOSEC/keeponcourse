import { errorMessage, type App } from "../app";
import { addDays, formatDate, formatDay, formatTime, todayISO } from "../dates";
import { findSession, loadFocus } from "../focus";
import { countConflicts, isDayOff, isOpen, moveSession, sessionTime, suggestFreeTime, type OtherPlan, type PlanSession, type StudyPlan } from "../plan";
import type { Course } from "../types";
import { isValidDate } from "../validation";
import { h, setChildren } from "./dom";
import { icon } from "./icons";
import { toast } from "./toast";

/**
 * "Move": one study session to another day or time, leaving the rest of the
 * plan alone. Warns when the new time overlaps another session and offers the
 * nearest free time. Undo puts the session back.
 */

let controller: ReturnType<typeof createMoveDialog> | null = null;

/** Sets up the dialog once, when the app starts. */
export function initMoveSession(app: App): void {
  if (controller) return;
  controller = createMoveDialog(app);
  document.body.append(controller.el);
}

export function openMoveSession(course: Course, session: PlanSession): void {
  controller?.open(course, session);
}

/** The timer finds its session by day, so a session can't be moved away under it. */
function timerRunning(course: Course, plan: StudyPlan, s: PlanSession): boolean {
  const focus = loadFocus();
  const running = Boolean(focus && focus.courseId === course.id && plan.sessions[findSession(plan, focus)] === s);
  if (running) toast("The focus timer is running for this session. Finish or discard it first.", { tone: "error" });
  return running;
}

async function saveMove(app: App, courseId: number, before: StudyPlan, index: number, date: string, time: string, note = ""): Promise<void> {
  await app.update(courseId, { plan: moveSession(before, index, date, time) });
  toast(`Session moved to ${formatDay(date)} at ${formatTime(time)}${note}`, {
    tone: "success",
    action: { label: "Undo", run: () => void app.update(courseId, { plan: before }).catch((e) => toast(errorMessage(e), { tone: "error" })) },
  });
}

/** Every other session, to check a moved one against. */
function otherSessions(app: App, courseId: number, plan: StudyPlan, index: number): OtherPlan[] {
  return app.courses.filter((c) => c.plan).map((c) => ({ name: c.name, plan: c.id === courseId ? { ...plan, sessions: plan.sessions.filter((_, i) => i !== index) } : c.plan! }));
}

/** "Move to tomorrow" on a reminder: no questions, same time, with Undo. */
export async function moveToTomorrow(app: App, course: Course, s: PlanSession): Promise<void> {
  const plan = course.plan;
  const index = plan?.sessions.indexOf(s) ?? -1;
  if (!plan || index < 0 || timerRunning(course, plan, s)) return;
  const date = addDays(todayISO(), 1);
  const time = sessionTime(plan, s);
  const clash = countConflicts([{ date, minutes: s.minutes, module: s.module }], time, otherSessions(app, course.id, plan, index));
  const note = clash.count ? ". It overlaps another session." : isDayOff(plan.days_off, date) ? ". That day is in your time off." : "";
  try {
    await saveMove(app, course.id, plan, index, date, time, note);
  } catch (error) {
    toast(errorMessage(error), { tone: "error" });
  }
}

export function createMoveDialog(app: App) {
  let course: Course | null = null;
  let session: PlanSession | null = null;
  let busy = false;

  const what = h("p", { class: "move-what" });
  const quick = h("div", { class: "day-chips", attrs: { role: "group", "aria-label": "Quick picks" } });
  const dateInput = h("input", { class: "input", attrs: { type: "date", id: "move-date", required: true }, on: { input: () => renderState() } });
  const timeInput = h("input", { class: "input", attrs: { type: "time", id: "move-time", required: true }, on: { input: () => renderState() } });
  const notes = h("div", { class: "move-notes", attrs: { "aria-live": "polite" } });
  const save = h("button", { class: "btn btn-primary", attrs: { type: "submit", form: "move-form" } }, icon("calendar", 17), h("span", {}, "Move session"));

  const dialog: HTMLDialogElement = h(
    "dialog",
    {
      class: "modal",
      attrs: { "aria-labelledby": "move-title" },
      on: {
        click: (event) => {
          if (event.target === dialog && !busy) dialog.close();
        },
        cancel: (event) => {
          if (busy) event.preventDefault();
        },
      },
    },
    h(
      "div",
      { class: "modal-form" },
      h(
        "header",
        { class: "modal-head" },
        h("h2", { attrs: { id: "move-title" } }, "Move session"),
        h("button", { class: "icon-btn", attrs: { type: "button", "aria-label": "Close" }, on: { click: () => !busy && dialog.close() } }, icon("x", 18)),
      ),
      h(
        "form",
        {
          class: "modal-body catchup",
          attrs: { id: "move-form", novalidate: true },
          on: {
            submit: (event) => {
              event.preventDefault();
              void onSave();
            },
          },
        },
        what,
        quick,
        h(
          "div",
          { class: "move-grid" },
          h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "move-date" } }, "Day"), dateInput),
          h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "move-time" } }, "Time"), timeInput),
        ),
        notes,
      ),
      h("footer", { class: "modal-foot" }, h("button", { class: "btn btn-ghost", attrs: { type: "button" }, on: { click: () => dialog.close() } }, "Cancel"), h("span", { class: "spacer" }), save),
    ),
  );

  /** The session as the plan has it now (it may have changed since the dialog opened). */
  function current(): { course: Course; plan: StudyPlan; index: number } | null {
    const c = app.courses.find((x) => x.id === course?.id);
    if (!c?.plan || !session) return null;
    const plan = c.plan;
    const wanted = session;
    let index = plan.sessions.indexOf(wanted);
    if (index < 0) index = plan.sessions.findIndex((s) => s.date === wanted.date && s.module === wanted.module && s.time === wanted.time && isOpen(plan, s));
    return index < 0 ? null : { course: c, plan, index };
  }

  /** What keeps this from being saved, or null when it's fine. */
  function problem(): string | null {
    if (!isValidDate(dateInput.value)) return "Pick a day.";
    if (dateInput.value < todayISO()) return "Pick today or a later day.";
    if (!/^\d{2}:\d{2}$/.test(timeInput.value)) return "Pick a time.";
    return null;
  }

  function renderState() {
    const now = current();
    if (!now || !session) return;
    const { plan, index } = now;
    const today = todayISO();
    const picks: [string, string][] = [
      ["Today", today],
      ["Tomorrow", addDays(today, 1)],
      ["A week later", addDays(session.date < today ? today : session.date, 7)],
    ];
    setChildren(
      quick,
      picks
        .filter(([, date]) => date !== session!.date)
        .map(([label, date]) =>
          h(
            "button",
            {
              class: "day-chip",
              attrs: { type: "button", "aria-pressed": dateInput.value === date },
              on: {
                click: (event) => {
                  dateInput.value = date;
                  renderState();
                  // The chips are redrawn; keep the keyboard where it was
                  const again = [...quick.querySelectorAll("button")].find((b) => b.textContent === label);
                  if (event.detail === 0) again?.focus();
                },
              },
            },
            label,
          ),
        ),
    );

    const issue = problem();
    save.disabled = busy || issue !== null;
    if (issue) {
      setChildren(notes, h("p", { class: "field-error", attrs: { role: "alert" } }, issue));
      return;
    }
    const due = plan.modules[session.module]?.due;
    const moved: PlanSession = { date: dateInput.value, minutes: session.minutes, module: session.module };
    const others = otherSessions(app, now.course.id, plan, index);
    const clash = countConflicts([moved], timeInput.value, others);
    const free = clash.count ? suggestFreeTime([moved], timeInput.value, others) : null;
    setChildren(
      notes,
      clash.count > 0 &&
        h(
          "div",
          { class: "move-note is-warn" },
          h("span", {}, clash.names[0] === now.course.name ? "That overlaps another session of this course." : `That overlaps your ${clash.names[0]} session.`),
          free &&
            h(
              "button",
              {
                class: "btn btn-secondary btn-sm",
                attrs: { type: "button" },
                on: {
                  click: () => {
                    timeInput.value = free;
                    renderState();
                    timeInput.focus();
                  },
                },
              },
              `Use ${formatTime(free)}`,
            ),
        ),
      due && moved.date > due.date && h("p", { class: "move-note is-warn" }, `That's after ${due.title} (${formatDay(due.date)}).`),
      isDayOff(plan.days_off, moved.date) && h("p", { class: "move-note is-warn" }, "That day is in your time off. You can still study then."),
      moved.date > now.course.target_date && session.date <= now.course.target_date && h("p", { class: "move-note is-warn" }, `That's after your target date (${formatDate(now.course.target_date)}).`),
    );
  }

  async function onSave() {
    const now = current();
    if (busy || problem()) return;
    if (!now) {
      dialog.close();
      toast("That session has changed. Open it again to move it.", { tone: "error" });
      return;
    }
    const { date, time } = { date: dateInput.value, time: timeInput.value };
    const before = now.plan;
    const was = before.sessions[now.index];
    if (was.date === date && sessionTime(before, was) === time) return dialog.close();
    busy = true;
    save.disabled = true;
    save.classList.add("loading");
    try {
      await saveMove(app, now.course.id, before, now.index, date, time);
      dialog.close();
    } catch (error) {
      toast(errorMessage(error), { tone: "error" });
    } finally {
      busy = false;
      save.disabled = false;
      save.classList.remove("loading");
    }
  }

  function open(target: Course, s: PlanSession) {
    const plan = target.plan;
    if (!plan || !isOpen(plan, s) || timerRunning(target, plan, s)) return;
    course = target;
    session = s;
    busy = false;
    const today = todayISO();
    const time = sessionTime(plan, s);
    setChildren(
      what,
      h("strong", {}, plan.modules[s.module].title),
      h("span", { class: "muted" }, `${target.name} · ${s.date < today ? "was due" : "now"} ${formatDay(s.date)}, ${formatTime(time)} · ${s.minutes} min`),
    );
    dateInput.min = today;
    // The likeliest wish: a missed session today, today's session tomorrow
    dateInput.value = s.date < today ? today : s.date === today ? addDays(today, 1) : s.date;
    timeInput.value = time;
    renderState();
    dialog.showModal();
  }

  return { el: dialog, open };
}
