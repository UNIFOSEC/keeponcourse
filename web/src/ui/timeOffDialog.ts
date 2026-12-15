import { errorMessage, type App } from "../app";
import { addDays, daysUntil, formatDate, formatDay, todayISO } from "../dates";
import { addDaysOff, finishDate, isOpen, mergeDaysOff, PLAN_LIMITS, removeDaysOff, sharedDaysOff, type DaysOff, type StudyPlan } from "../plan";
import type { Course } from "../types";
import { isValidDate } from "../validation";
import { h, setChildren } from "./dom";
import { icon } from "./icons";
import { toast } from "./toast";

type Planned = Course & { plan: StudyPlan };

/** Courses time off applies to: the ones with study left to do. */
const planned = (app: App) => app.courses.filter((c): c is Planned => Boolean(c.plan && c.status !== "Completed" && c.plan.modules.some((m) => !m.done)));

export const canTakeTimeOff = (app: App) => planned(app).length > 0;

/** "Dec 21" or "Dec 21 – Jan 2" (with weekdays) */
export const describeDaysOff = ({ start, end }: DaysOff) => (start === end ? formatDay(start) : `${formatDay(start)} – ${formatDay(end)}`);

/** How many upcoming sessions land on a different day. */
function movedCount(before: StudyPlan, after: StudyPlan): number {
  const dates = (p: StudyPlan) => p.sessions.filter((s) => isOpen(p, s)).map((s) => s.date);
  const now = dates(after);
  return dates(before).filter((date, i) => date !== now[i]).length;
}

/**
 * "Time off": days with no study sessions, for every course at once. Sessions
 * on those days move to the next study days; a live preview shows what that
 * does to each course's finish date before anything is saved.
 */
export function createTimeOffDialog(app: App) {
  let busy = false;

  const list = h("ul", { class: "timeoff-list" });
  const preview = h("div", { attrs: { "aria-live": "polite" } });
  const startInput = h("input", {
    class: "input",
    attrs: { type: "date", id: "timeoff-start" },
    on: {
      input: () => {
        if (isValidDate(startInput.value) && endInput.value < startInput.value) endInput.value = startInput.value;
        endInput.min = startInput.value;
        renderPreview();
      },
    },
  });
  const endInput = h("input", { class: "input", attrs: { type: "date", id: "timeoff-end" }, on: { input: () => renderPreview() } });
  const save = h("button", { class: "btn btn-primary", attrs: { type: "submit", form: "timeoff-form" } }, icon("plus", 17), h("span", {}, "Add time off"));

  const dialog: HTMLDialogElement = h(
    "dialog",
    {
      class: "modal",
      attrs: { "aria-labelledby": "timeoff-title" },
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
        h("h2", { attrs: { id: "timeoff-title" } }, "Time off"),
        h("button", { class: "icon-btn", attrs: { type: "button", "aria-label": "Close" }, on: { click: () => !busy && dialog.close() } }, icon("x", 18)),
      ),
      h(
        "form",
        {
          class: "modal-body catchup",
          attrs: { id: "timeoff-form", novalidate: true },
          on: {
            submit: (event) => {
              event.preventDefault();
              void onAdd();
            },
          },
        },
        h("p", {}, "Going away, or a busy week ahead? Sessions on these days move to your next study days, in every course."),
        list,
        h(
          "div",
          { class: "move-grid" },
          h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "timeoff-start" } }, "First day off"), startInput),
          h("div", { class: "field" }, h("label", { class: "field-label", attrs: { for: "timeoff-end" } }, "Last day off"), endInput),
        ),
        preview,
      ),
      h("footer", { class: "modal-foot" }, h("button", { class: "btn btn-ghost", attrs: { type: "button" }, on: { click: () => dialog.close() } }, "Close"), h("span", { class: "spacer" }), save),
    ),
  );

  const ranges = () => sharedDaysOff(planned(app).map((c) => c.plan));

  function problem(): string | null {
    const [start, end] = [startInput.value, endInput.value];
    if (!isValidDate(start) || !isValidDate(end)) return "Pick the first and last day.";
    if (start < todayISO()) return "Time off starts today or later.";
    if (end < start) return "The last day is before the first.";
    if (daysUntil(end, start) >= PLAN_LIMITS.daysOffLength) return "Time off can be up to a year long.";
    if (ranges().some((r) => r.start <= start && r.end >= end)) return "You already have those days off.";
    if (ranges().length >= PLAN_LIMITS.daysOff) return `You can have up to ${PLAN_LIMITS.daysOff} periods of time off.`;
    return null;
  }

  function changes(): { course: Planned; plan: StudyPlan }[] {
    const added = { start: startInput.value, end: endInput.value };
    const all = mergeDaysOff([...ranges(), added]);
    return planned(app).map((course) => ({ course, plan: addDaysOff(course.plan, all, added) }));
  }

  function renderPreview() {
    const issue = problem();
    save.disabled = busy || issue !== null;
    if (issue) {
      setChildren(preview, h("p", { class: "field-error", attrs: { role: "alert" } }, issue));
      return;
    }
    const moves = changes()
      .map((c) => ({ ...c, moved: movedCount(c.course.plan, c.plan), end: finishDate(c.plan) }))
      .filter((c) => c.moved > 0);
    setChildren(
      preview,
      h(
        "div",
        { class: "catchup-summary" },
        moves.length === 0
          ? h("p", {}, "No sessions on those days. New plans will skip them too.")
          : moves.map(({ course, moved, end }) => {
              const late = end ? -daysUntil(course.target_date, end) : 0;
              return h(
                "div",
                { class: "timeoff-change" },
                h("strong", {}, course.name),
                h("span", {}, `${moved} session${moved === 1 ? " moves" : "s move"}, finishing ${formatDate(end!)}`),
                late > 0 && h("span", { class: "timeoff-late" }, icon("alert", 14), `${late} day${late === 1 ? "" : "s"} after your target date`),
              );
            }),
      ),
    );
  }

  function renderList() {
    const off = ranges();
    list.hidden = off.length === 0;
    setChildren(
      list,
      off.map((r) =>
        h(
          "li",
          {},
          icon("calendar", 16),
          h("span", {}, describeDaysOff(r)),
          h("button", { class: "btn btn-ghost-danger btn-sm", attrs: { type: "button", "aria-label": `Remove time off ${describeDaysOff(r)}` }, on: { click: () => void onRemove(r) } }, "Remove"),
        ),
      ),
    );
  }

  /** Saves a new plan for each course, and puts them all back if one fails. */
  async function apply(next: { course: Planned; plan: StudyPlan }[], message: string): Promise<boolean> {
    const before = next.map(({ course }) => ({ id: course.id, plan: course.plan }));
    const putBack = async (items: typeof before) => {
      for (const { id, plan } of items) await app.update(id, { plan });
    };
    const saved: typeof before = [];
    busy = true;
    save.disabled = true;
    save.classList.add("loading");
    try {
      for (const [i, { course, plan }] of next.entries()) {
        await app.update(course.id, { plan });
        saved.push(before[i]);
      }
      toast(message, {
        tone: "success",
        action: { label: "Undo", run: () => void putBack(before).then(() => dialog.open && refresh()).catch((e) => toast(errorMessage(e), { tone: "error" })) },
      });
      return true;
    } catch (error) {
      await putBack(saved).catch(() => {});
      toast(errorMessage(error), { tone: "error" });
      return false;
    } finally {
      busy = false;
      save.classList.remove("loading");
      refresh();
    }
  }

  async function onAdd() {
    if (busy || problem()) return;
    const label = describeDaysOff({ start: startInput.value, end: endInput.value });
    if (await apply(changes(), `Time off added: ${label}`)) dialog.close();
  }

  async function onRemove(range: DaysOff) {
    if (busy) return;
    const left = ranges().filter((r) => r.start !== range.start);
    await apply(
      planned(app).map((course) => ({ course, plan: removeDaysOff(course.plan, left, range) })),
      "Time off removed. Your sessions moved back up.",
    );
  }

  function refresh() {
    renderList();
    renderPreview();
  }

  function open() {
    busy = false;
    const today = todayISO();
    startInput.min = today;
    // A week from tomorrow, or from the end of time off already planned then
    let start = addDays(today, 1);
    for (const r of ranges()) if (r.start <= start && r.end >= start) start = addDays(r.end, 1);
    startInput.value = start;
    endInput.min = start;
    endInput.value = addDays(start, 6);
    refresh();
    dialog.showModal();
  }

  return { el: dialog, open };
}
