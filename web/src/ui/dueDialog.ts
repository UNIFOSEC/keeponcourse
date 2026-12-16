import { errorMessage, type App } from "../app";
import { daysUntil, formatDate, formatDay, formatTime, todayISO } from "../dates";
import { dueEffect, dueItems, finishDate, isDueAhead, materialsFit, PLAN_LIMITS, removeDue, setDue, type DueDate, type DueItem, type StudyPlan } from "../plan";
import type { Course } from "../types";
import { isValidDate } from "../validation";
import { cx, h, setChildren, type Child } from "./dom";
import { icon } from "./icons";
import { toast } from "./toast";

/**
 * Exams and deadlines: one dialog to add or change one, with a live preview
 * of the review sessions it adds and what that does to the rest of the plan,
 * and the row that shows one on the course, the Calendar and the Overview.
 */

type Planned = Course & { plan: StudyPlan };
export interface CourseDue extends DueItem {
  course: Planned;
}

let controller: ReturnType<typeof createDueDialog> | null = null;

/** Sets up the dialog once, when the app starts. */
export function initDue(app: App): void {
  if (controller) return;
  controller = createDueDialog(app);
  document.body.append(controller.el);
}

/** Opens the dialog: to change one (course and index), to add one to a course, or to add one and pick the course there. */
export function openDue(course: Course | null = null, index: number | null = null): void {
  controller?.open(course, index);
}

const active = (courses: Course[]) => courses.filter((c): c is Planned => Boolean(c.plan && c.status !== "Completed"));

/** Everything still ahead across unfinished courses, soonest first. */
export const dueAhead = (courses: Course[], today = todayISO()): CourseDue[] =>
  active(courses)
    .flatMap((course) => dueItems(course.plan).map((item) => ({ ...item, course })))
    .filter((item) => isDueAhead(item, today))
    .sort((a, b) => a.due.date.localeCompare(b.due.date) || (a.due.time ?? "").localeCompare(b.due.time ?? ""));

/** "Today", "In 3 days", "2 days late" */
export function whenDue(due: DueDate, today = todayISO()): string {
  const days = daysUntil(due.date, today);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1) return `In ${days} days`;
  if (due.kind === "exam") return "Done";
  return `${-days} day${days === -1 ? "" : "s"} late`;
}

/** One exam or deadline. Opens the dialog; a deadline can be ticked off. */
export function dueRow(app: App, course: Course, { index, module, due }: DueItem, { showCourse = false, extra = null as Child } = {}): HTMLElement {
  const today = todayISO();
  const over = due.kind === "exam" ? due.date < today : module.done;
  const days = daysUntil(due.date, today);
  const label = due.kind === "exam" ? "Exam" : "Deadline";
  return h(
    "li",
    { class: cx("due-row", over && "is-over", !over && days <= 3 && "is-soon") },
    h("span", { class: "due-icon" }, icon("flag", 15)),
    h(
      "button",
      { class: "due-main", attrs: { type: "button", "aria-label": `${label}: ${due.title}, ${formatDate(due.date)}. Change it.` }, on: { click: () => openDue(course, index) } },
      h("strong", {}, due.title),
      h("span", { class: "muted" }, `${showCourse ? `${course.name} · ` : `${label} · `}${formatDay(due.date)}${due.time ? `, ${formatTime(due.time)}` : ""}`),
    ),
    h("span", { class: "due-when" }, due.kind === "deadline" && module.done ? "Done" : whenDue(due, today)),
    due.kind === "deadline" &&
      h(
        "button",
        {
          class: cx("checkin-btn", !module.done && "checkin-done"),
          attrs: { type: "button", "aria-label": module.done ? `Reopen "${due.title}"` : `Mark "${due.title}" done` },
          on: { click: () => void tick(app, course, index, !module.done) },
        },
        module.done ? "Undo" : [icon("check", 14), "Done"],
      ),
    extra,
  );
}

async function tick(app: App, course: Course, index: number, done: boolean) {
  const before = course.plan;
  if (!before) return;
  const name = before.modules[index]?.due?.title ?? "";
  try {
    await app.update(course.id, { plan: { ...before, modules: before.modules.map((m, i) => (i === index ? { ...m, done } : m)) } });
    if (done) toast(`Done: ${name}. Nice work!`, { tone: "success", action: { label: "Undo", run: () => void tick(app, app.courses.find((c) => c.id === course.id) ?? course, index, false) } });
  } catch (error) {
    toast(errorMessage(error), { tone: "error" });
  }
}

export function createDueDialog(app: App) {
  let course: Planned | null = null;
  let index: number | null = null;
  let kind: DueDate["kind"] = "exam";
  let countTouched = false;
  let busy = false;

  const title = h("h2", { attrs: { id: "exam-title" } });
  const courseSelect = h("select", { class: "input select", attrs: { id: "exam-course" }, on: { change: () => ((course = active(app.courses).find((c) => c.id === Number(courseSelect.value)) ?? null), render()) } });
  const courseField = h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "exam-course" } }, "Course"), courseSelect);
  const kinds = h("div", { class: "day-chips", attrs: { role: "group", "aria-label": "Type" } });
  const name = h("input", { class: "input", attrs: { id: "exam-name", maxlength: PLAN_LIMITS.dueTitle, autocomplete: "off" }, on: { input: () => render() } });
  const date = h("input", { class: "input", attrs: { id: "exam-date", type: "date" }, on: { input: () => render() } });
  const time = h("input", { class: "input", attrs: { id: "exam-time", type: "time" }, on: { input: () => render() } });
  const countLabel = h("label", { class: "field-label", attrs: { for: "exam-count" } });
  const count = h("select", { class: "input select", attrs: { id: "exam-count" }, on: { change: () => ((countTouched = true), render()) } });
  const preview = h("div", { attrs: { "aria-live": "polite" } });
  const message = h("p", { class: "field-error", attrs: { role: "alert" } });
  const remove = h("button", { class: "btn btn-ghost-danger", attrs: { type: "button" }, on: { click: () => void onRemove() } }, icon("trash", 16), h("span", {}, "Remove"));
  const save = h("button", { class: "btn btn-primary", attrs: { type: "submit" } }, h("span", {}));

  const dialog: HTMLDialogElement = h(
    "dialog",
    {
      class: "modal",
      attrs: { "aria-labelledby": "exam-title" },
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
      "form",
      {
        class: "modal-form",
        attrs: { novalidate: true },
        on: {
          submit: (event) => {
            event.preventDefault();
            void onSave();
          },
        },
      },
      h(
        "header",
        { class: "modal-head" },
        title,
        h("button", { class: "icon-btn", attrs: { type: "button", "aria-label": "Close" }, on: { click: () => !busy && dialog.close() } }, icon("x", 18)),
      ),
      h(
        "div",
        { class: "modal-body catchup" },
        courseField,
        kinds,
        h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "exam-name" } }, "Name"), name),
        h(
          "div",
          { class: "move-grid" },
          h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "exam-date" } }, "Date"), date),
          h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "exam-time" } }, "Time (optional)"), time),
        ),
        h("div", { class: "field" }, countLabel, count),
        preview,
        message,
      ),
      h("footer", { class: "modal-foot" }, remove, h("button", { class: "btn btn-ghost", attrs: { type: "button" }, on: { click: () => dialog.close() } }, "Cancel"), h("span", { class: "spacer" }), save),
    ),
  );

  /** The plan as it is now; the entry may have moved or gone since the dialog opened. */
  const plan = () => app.courses.find((c) => c.id === course?.id)?.plan ?? null;

  function value(): DueDate | null {
    if (!name.value.trim() || !isValidDate(date.value)) return null;
    return { kind, title: name.value.trim(), date: date.value, ...(time.value ? { time: time.value } : {}) };
  }

  function problem(p: StudyPlan): string | null {
    if (!isValidDate(date.value)) return "Pick the date.";
    const was = index === null ? null : p.modules[index]?.due;
    if (date.value < todayISO() && was?.date !== date.value) return "Pick today or a later day.";
    if (index === null && dueItems(p).length >= PLAN_LIMITS.due) return `A course can have up to ${PLAN_LIMITS.due} exams and deadlines. Remove one that's over first.`;
    if (!name.value.trim()) return "Give it a name.";
    return null;
  }

  function render() {
    const p = plan();
    if (!p) return;
    const exam = kind === "exam";
    setChildren(
      kinds,
      (["exam", "deadline"] as const).map((k) =>
        h(
          "button",
          {
            class: "day-chip",
            attrs: { type: "button", id: `exam-kind-${k}`, "aria-pressed": kind === k },
            on: {
              click: () => {
                kind = k;
                if (!countTouched) count.value = k === "exam" ? "3" : "0";
                render();
                document.getElementById(`exam-kind-${k}`)?.focus();
              },
            },
          },
          k === "exam" ? "Exam" : "Deadline",
        ),
      ),
    );
    name.placeholder = exam ? "e.g. Midterm" : "e.g. Essay";
    countLabel.textContent = exam ? "Review sessions before it" : "Sessions to work on it";
    const picked = count.value;
    setChildren(count, Array.from({ length: PLAN_LIMITS.dueSessions + 1 }, (_, n) => h("option", { attrs: { value: n } }, n === 0 ? "None" : `${n} session${n === 1 ? "" : "s"} of ${p.session_minutes} min`)));
    count.value = picked || (exam ? "3" : "0");

    const issue = problem(p);
    const due = value();
    save.disabled = busy || issue !== null;
    // Not an error until there's something to correct
    message.textContent = issue && isValidDate(date.value) && issue !== "Give it a name." ? issue : "";
    setChildren(preview);
    if (message.textContent || !isValidDate(date.value)) return;
    const draft = due ?? { kind, title: exam ? "Exam" : "Deadline", date: date.value };
    const after = setDue(p, index, draft, Number(count.value));
    const at = index ?? after.modules.length - 1;
    const { reviews, moved, newlyLate } = dueEffect(p, after, at);
    const done = after.sessions.filter((s) => s.module === at && s.status === "done").length;
    const wanted = after.modules[at].done ? 0 : Math.max(0, Number(count.value) - done);
    const end = finishDate(after);
    const word = (n: number) => `${n} ${exam ? "review " : ""}session${n === 1 ? "" : "s"}`;
    if (!wanted && !moved) return;
    setChildren(
      preview,
      h(
        "div",
        { class: "catchup-summary" },
        reviews.length > 0 && h("p", {}, icon("calendar", 16), h("span", {}, `${word(reviews.length)}: `, h("strong", {}, reviews.map(formatDay).join(" · ")), ".")),
        reviews.length < wanted &&
          h("p", { class: "due-warn" }, icon("alert", 16), h("span", {}, reviews.length ? `Only ${word(reviews.length)} of ${wanted} fit${reviews.length === 1 ? "s" : ""} before then.` : "There are no free study days before then.")),
        moved > 0 && h("p", {}, `${moved} other session${moved === 1 ? " moves" : "s move"} to make room${end ? `, finishing ${formatDate(end)}` : ""}.`),
        exam &&
          newlyLate > 0 &&
          h("p", { class: "due-warn" }, icon("alert", 16), h("span", {}, `${newlyLate} course session${newlyLate === 1 ? "" : "s"} now come${newlyLate === 1 ? "s" : ""} after the exam. Review less, or add a study day with Change schedule.`)),
      ),
    );
  }

  async function store(after: StudyPlan, text: string) {
    const before = plan();
    if (!before || !course) return;
    const id = course.id;
    busy = true;
    save.disabled = remove.disabled = true;
    try {
      await app.update(id, { plan: after });
      dialog.close();
      toast(text, { tone: "success", action: { label: "Undo", run: () => void app.update(id, { plan: before }).catch((e) => toast(errorMessage(e), { tone: "error" })) } });
    } catch (error) {
      message.textContent = errorMessage(error);
    } finally {
      busy = false;
      save.disabled = remove.disabled = false;
    }
  }

  async function onSave() {
    const p = plan();
    if (busy || !p) return;
    const due = value();
    const issue = problem(p);
    if (issue || !due) {
      message.textContent = issue ?? "";
      (isValidDate(date.value) ? name : date).focus();
      return;
    }
    const after = setDue(p, index, due, Number(count.value));
    if (!materialsFit(after) && materialsFit(p)) {
      message.textContent = "This plan is full. Clear out notes from a module you've finished, then try again.";
      return;
    }
    await store(after, `${index === null ? "Added" : "Saved"}: ${due.title}, ${formatDay(due.date)}`);
  }

  async function onRemove() {
    const p = plan();
    if (busy || !p || index === null) return;
    await store(removeDue(p, index), `Removed: ${p.modules[index]?.due?.title ?? ""}`);
  }

  function open(target: Course | null, at: number | null) {
    const options = active(app.courses);
    course = target?.plan ? (target as Planned) : (options[0] ?? null);
    const due = at === null ? null : course?.plan.modules[at]?.due;
    if (!course || dialog.open || (at !== null && !due)) return;
    index = at;
    busy = false;
    kind = due?.kind ?? "exam";
    countTouched = at !== null;
    title.textContent = at === null ? "Add an exam or deadline" : `Change ${kind === "exam" ? "exam" : "deadline"}`;
    courseField.hidden = target !== null || options.length < 2;
    setChildren(courseSelect, options.map((c) => h("option", { attrs: { value: c.id, selected: c.id === course!.id } }, c.name)));
    name.value = due?.title ?? "";
    date.value = due?.date ?? "";
    date.min = todayISO();
    time.value = due?.time ?? "";
    remove.hidden = at === null;
    save.firstElementChild!.textContent = at === null ? "Add" : "Save";
    message.textContent = "";
    render();
    count.value = String(at === null ? 3 : Math.min(PLAN_LIMITS.dueSessions, Math.round((course.plan.modules[at].hours * 60) / course.plan.session_minutes)));
    render();
    dialog.showModal();
    if (at === null) name.focus();
  }

  return { el: dialog, open };
}
