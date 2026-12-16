// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../src/app";
import { buildIcs } from "../src/ics";
import {
  addDaysOff,
  catchUp,
  dueEffect,
  dueItems,
  isDueAhead,
  isOpen,
  missedSessions,
  moduleLabel,
  moveSession,
  progress,
  removeDaysOff,
  removeDue,
  sanitizePlan,
  schedule,
  setDue,
  setSessionStatus,
  type DueDate,
  type StudyPlan,
} from "../src/plan";
import type { Course } from "../src/types";
import { createDueDialog, dueAhead, whenDue } from "../src/ui/dueDialog";

const TODAY = "2026-11-02"; // a Monday
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 2, 9));
});

/** Six 1-hour sessions on Mon/Wed/Fri from Nov 2: 2, 4, 6 (One), 9, 11, 13 (Two) */
function plan(overrides: Partial<StudyPlan> = {}): StudyPlan {
  const modules = ["One", "Two"].map((title) => ({ title, summary: "", hours: 3, done: false }));
  const opts = { startDate: TODAY, days: [1, 3, 5], sessionMinutes: 60 };
  return { version: 1, days: opts.days, session_minutes: 60, start_time: "19:00", start_date: TODAY, modules, sessions: schedule(modules, opts), ...overrides };
}
const exam = (date: string, title = "Midterm"): DueDate => ({ kind: "exam", title, date });
const essay = (date: string): DueDate => ({ kind: "deadline", title: "Essay", date });
const days = (p: StudyPlan, module?: number) => p.sessions.filter((s) => (module === undefined ? !p.modules[s.module].due : s.module === module)).map((s) => s.date.slice(5));

describe("adding an exam", () => {
  it("puts reviews on the last study days before it and moves the course's sessions around them", () => {
    const p = setDue(plan(), null, exam("2026-11-12"), 2, TODAY);
    expect(p.modules[2]).toEqual({ title: "Review for Midterm", summary: "", hours: 2, done: false, due: exam("2026-11-12") });
    expect(days(p, 2)).toEqual(["11-09", "11-11"]);
    expect(days(p)).toEqual(["11-02", "11-04", "11-06", "11-13", "11-16", "11-18"]);
    expect(dueEffect(plan(), p, 2, TODAY)).toEqual({ reviews: ["2026-11-09", "2026-11-11"], moved: 3, late: 3, newlyLate: 2 });
    expect(sanitizePlan(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it("moves nothing when the days before it are free, and can have no reviews", () => {
    const p = setDue(plan(), null, exam("2026-11-30"), 3, TODAY);
    expect(days(p)).toEqual(days(plan()));
    expect(days(p, 2)).toEqual(["11-23", "11-25", "11-27"]);
    const none = setDue(plan(), null, exam("2026-11-12"), 0, TODAY);
    expect(none.sessions).toEqual(plan().sessions);
    expect(sanitizePlan(none)!.modules[2].hours).toBe(0);
  });

  it("places what fits when it's soon", () => {
    expect(days(setDue(plan(), null, exam("2026-11-05"), 4, TODAY), 2)).toEqual(["11-02", "11-04"]);
    expect(days(setDue(plan(), null, exam(TODAY), 2, TODAY), 2)).toEqual([]);
  });

  it("leaves sessions moved by hand, checked-in days and other exams' reviews alone", () => {
    let p = setSessionStatus(plan(), 0, "done").plan;
    p = moveSession(p, 4, "2026-11-11", "08:00"); // Nov 11 now has a time of its own
    p = setDue(p, null, exam("2026-11-14", "First"), 1, TODAY);
    expect(days(p, 2)).toEqual(["11-13"]);
    p = setDue(p, null, exam("2026-11-14", "Second"), 2, TODAY);
    expect(days(p, 3)).toEqual(["11-06", "11-09"]);
    expect(days(p, 2)).toEqual(["11-13"]);
    expect(p.sessions.find((s) => s.date === "2026-11-11")).toMatchObject({ time: "08:00" });
    expect(p.sessions[0]).toMatchObject({ date: TODAY, status: "done" });
  });
});

describe("changing and removing", () => {
  it("gives the days back: removing one restores the plan", () => {
    const p = setDue(plan(), null, exam("2026-11-12"), 2, TODAY);
    expect(removeDue(p, 2, TODAY)).toEqual(plan());
  });

  it("moves the reviews with the date, and can change how many", () => {
    const p = setDue(plan(), null, exam("2026-11-12"), 2, TODAY);
    const later = setDue(p, 2, exam("2026-11-24", "Final"), 3, TODAY);
    expect(days(later, 2)).toEqual(["11-18", "11-20", "11-23"]);
    expect(days(later)).toEqual(days(plan()));
    expect(later.modules[2].title).toBe("Review for Final");
    expect(setDue(later, 2, exam("2026-11-12"), 2, TODAY)).toEqual(p);
  });

  it("keeps reviews already done, as a finished module if the exam is removed", () => {
    let p = setDue(plan(), null, exam("2026-11-12"), 2, TODAY);
    p = setDue(p, null, essay("2026-11-30"), 1, TODAY);
    p = setSessionStatus(p, p.sessions.findIndex((s) => s.module === 2), "done", 50).plan;
    expect(days(setDue(p, 2, exam("2026-11-12"), 2, TODAY), 2)).toHaveLength(2);
    const removed = removeDue(p, 2, TODAY);
    expect(removed.modules[2]).toEqual({ title: "Review for Midterm", summary: "", hours: 2, done: true });
    expect(removed.sessions.filter((s) => s.module === 2)).toEqual([{ date: "2026-11-09", minutes: 60, module: 2, status: "done", actual_minutes: 50 }]);
    // Removing the first of two keeps the other one's sessions its own
    const q = removeDue(setDue(setDue(plan(), null, exam("2026-11-12"), 1, TODAY), null, essay("2026-11-30"), 1, TODAY), 2, TODAY);
    expect(q.sessions.filter((s) => s.module === 2).map((s) => s.date)).toEqual(["2026-11-27"]);
  });
});

describe("the rest of the plan", () => {
  it("catching up keeps reviews before the exam, and works on a late deadline first", () => {
    const p = setDue(setDue(plan(), null, exam("2026-11-12"), 2, TODAY), null, essay("2026-11-05"), 1, TODAY);
    const c = catchUp(p, { today: "2026-11-08", days: [1, 2, 3, 4, 5] });
    expect(days({ ...c, sessions: c.sessions.filter((s) => !s.status) }, 2)).toEqual(["11-10", "11-11"]);
    expect(days({ ...c, sessions: c.sessions.filter((s) => !s.status) }, 3)).toEqual(["11-09"]);
    expect(c.sessions.filter((s) => !s.status && s.date === "2026-11-12")).toHaveLength(1); // course work goes on after it
  });

  it("time off moves reviews earlier, not past the exam", () => {
    const p = setDue(plan(), null, exam("2026-11-12"), 2, TODAY);
    const off = { start: "2026-11-11", end: "2026-11-11" };
    const away = addDaysOff(p, [off], off, TODAY);
    expect(days(away, 2)).toEqual(["11-06", "11-09"]);
    expect(days(away)).toEqual(["11-02", "11-04", "11-13", "11-16", "11-18", "11-20"]);
    const back = removeDaysOff(away, [], off, TODAY);
    expect(days(back, 2)).toEqual(["11-06", "11-09"]);
    expect(days(back)).toEqual(["11-02", "11-04", "11-11", "11-13", "11-16", "11-18"]);
  });

  it("doesn't count them as modules, and a past exam leaves nothing to catch up on", () => {
    const p = setDue(plan(), null, exam("2026-11-12"), 2, TODAY);
    expect(progress(p).total).toBe(2);
    expect([0, 1, 2].map((i) => moduleLabel(p, i, (d) => d))).toEqual(["Module 1 of 2", "Module 2 of 2", "Exam 2026-11-12"]);
    vi.setSystemTime(new Date(2026, 10, 13, 9));
    const after = sanitizePlan(p)!;
    expect(after.modules[2].done).toBe(true);
    expect(missedSessions(after).every((s) => s.module !== 2)).toBe(true);
    expect(catchUp(after).sessions.some((s) => s.module === 2 && !s.status)).toBe(false);
  });

  it("a deadline stays open until it's ticked off, even when its sessions are done", () => {
    const p = setDue(plan(), null, essay("2026-11-30"), 1, TODAY);
    const i = p.sessions.findIndex((s) => s.module === 2);
    const { plan: done, finishedModule } = setSessionStatus(p, i, "done");
    expect([finishedModule, done.modules[2].done]).toEqual([null, false]);
    expect(isDueAhead(dueItems(done)[0], "2026-12-05")).toBe(true);
    const handedIn = { ...done, modules: done.modules.map((m, k) => (k === 2 ? { ...m, done: true } : m)) };
    expect(setDue(handedIn, 2, { ...essay("2026-11-30"), title: "Long essay" }, 4, TODAY).modules[2].done).toBe(true);
  });

  it("ignores malformed ones from storage", () => {
    const raw = plan() as unknown as { modules: unknown[] };
    raw.modules = [...raw.modules, { title: "A", hours: 1, due: { kind: "party", title: "x", date: TODAY } }, { title: "B", hours: 1, due: { kind: "exam", title: "B", date: "soon" } }, { title: "C", hours: 1, due: { kind: "exam", title: "C", date: "2026-12-01", time: "99:99" } }];
    expect(sanitizePlan(raw)!.modules.slice(2).map((m) => m.due)).toEqual([undefined, undefined, { kind: "exam", title: "C", date: "2026-12-01" }]);
  });

  it("holds up for any mix of changes: nothing lost, no shared days, no review on or after its exam", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const iso = (n: number) => `2026-${n < 29 ? "11" : "12"}-${String(n < 29 ? n + 2 : n - 28).padStart(2, "0")}`; // Nov 2 on
    for (let round = 0; round < 400; round++) {
      let p = plan({ days: [[1, 3, 5], [0, 1, 2, 3, 4, 5, 6], [2]][rand(3)] });
      p = { ...p, sessions: schedule(p.modules, { startDate: TODAY, days: p.days, sessionMinutes: 60 }) };
      for (let step = 0; step < 5; step++) {
        const items = dueItems(p);
        const op = rand(6);
        if (op <= 1 || !items.length) p = setDue(p, null, rand(3) ? exam(iso(rand(45)), `E${step}`) : essay(iso(rand(45))), rand(5), TODAY);
        else if (op === 2) p = setDue(p, items[rand(items.length)].index, exam(iso(rand(45))), rand(5), TODAY);
        else if (op === 3) p = removeDue(p, items[rand(items.length)].index, TODAY);
        else if (op === 4) {
          const off = { start: iso(rand(20)), end: "" };
          off.end = iso(Number(off.start.slice(8)) - 2 + rand(5));
          p = addDaysOff(p, [off], off, TODAY);
        } else p = catchUp(p, { today: TODAY });
        const open = p.sessions.filter((s) => isOpen(p, s));
        expect(open.filter((s) => !p.modules[s.module].due)).toHaveLength(6);
        expect(new Set(open.map((s) => s.date)).size).toBe(open.length);
        for (const s of open) {
          const due = p.modules[s.module].due;
          if (due?.kind === "exam") expect(s.date < due.date).toBe(true);
          expect(p.days_off?.some((r) => s.date >= r.start && s.date <= r.end) ?? false).toBe(false);
        }
        const order = open.filter((s) => !p.modules[s.module].due).map((s) => s.module);
        expect(order).toEqual([...order].sort());
        expect(sanitizePlan(JSON.parse(JSON.stringify(p)))).toEqual(p);
      }
    }
  });
});

describe("showing them", () => {
  it("says when", () => {
    expect(["2026-11-02", "2026-11-03", "2026-11-09", "2026-11-01"].map((d) => whenDue(essay(d)))).toEqual(["Today", "Tomorrow", "In 7 days", "1 day late"]);
  });

  it("exports an event for each, all day unless it has a time", () => {
    const p = setDue(setDue(plan(), null, exam("2026-11-30"), 1, TODAY), null, { ...essay("2026-12-31"), time: "17:00" }, 0, TODAY);
    const course = { id: 4, name: "Bio", plan: p } as unknown as Course;
    const { text } = buildIcs([{ course, plan: p }], TODAY);
    expect(text).toContain("DTSTART;VALUE=DATE:20261130\r\nDTEND;VALUE=DATE:20261201\r\nSUMMARY:Exam: Bio · Midterm");
    expect(text).toMatch(/DTSTART:202\d{5}T\d{6}Z\r\nDURATION:PT1H\r\nSUMMARY:Due: Bio · Essay/);
    expect(text).toContain("SUMMARY:Study: Bio · Review for Midterm");
  });
});

describe("the dialog", () => {
  let course: Course;
  let d: ReturnType<typeof createDueDialog>;
  let app: App;
  const q = <T extends HTMLElement>(s: string) => d.el.querySelector<T>(s)!;
  const set = (s: string, value: string, event = "input") => {
    q<HTMLInputElement>(s).value = value;
    q(s).dispatchEvent(new Event(event));
  };
  const submit = async () => {
    q("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    course = { id: 1, name: "Bio", description: "d", target_date: "2026-12-01", status: "In Progress", created_at: "", plan: plan() };
    app = { get courses() { return [course]; }, update: vi.fn(async (_id: number, patch: Partial<Course>) => Object.assign(course, patch)) } as unknown as App;
    d = createDueDialog(app);
    document.body.replaceChildren(d.el);
  });

  it("previews the reviews and what moves, then saves exactly that", async () => {
    d.open(course, null);
    set("#exam-name", "Midterm");
    set("#exam-date", "2026-11-12");
    expect(q(".catchup-summary").textContent).toContain("3 review sessions: ");
    expect(q(".catchup-summary").textContent).toContain("4 other sessions move to make room");
    expect(q(".catchup-summary").textContent).toContain("now come after the exam");
    set("#exam-count", "2", "change");
    await submit();
    expect(course.plan).toEqual(setDue(plan(), null, exam("2026-11-12"), 2, TODAY));
    expect(d.el.open).toBe(false);
    expect(dueAhead([course]).map((x) => x.due.title)).toEqual(["Midterm"]);
  });

  it("a deadline starts with no sessions; opening one again shows what was saved", async () => {
    d.open(course, null);
    q("#exam-kind-deadline").click();
    set("#exam-name", "Essay");
    set("#exam-date", "2026-11-20");
    expect(q<HTMLSelectElement>("#exam-count").value).toBe("0");
    await submit();
    expect(course.plan!.sessions).toEqual(plan().sessions);
    d.open(course, 2);
    expect([q("#exam-title").textContent, q<HTMLInputElement>("#exam-name").value, q<HTMLSelectElement>("#exam-count").value]).toEqual(["Change deadline", "Essay", "0"]);
  });

  it("refuses a day that's gone and a missing name", async () => {
    d.open(course, null);
    set("#exam-date", "2026-11-01");
    expect(q("[role=alert]").textContent).toBe("Pick today or a later day.");
    set("#exam-date", "2026-11-20");
    await submit();
    expect(q("[role=alert]").textContent).toBe("Give it a name.");
    expect(app.update).not.toHaveBeenCalled();
  });
});
