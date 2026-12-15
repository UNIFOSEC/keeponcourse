import { describe, expect, it } from "vitest";
import {
  addDaysOff,
  catchUp,
  countConflicts,
  mergeDaysOff,
  moveSession,
  nextSession,
  removeDaysOff,
  retime,
  sanitizePlan,
  schedule,
  sessionTime,
  setSessionStatus,
  sharedDaysOff,
  type StudyPlan,
} from "../src/plan";

const MON = 1;
const WED = 3;
const FRI = 5;

/** Six 1-hour sessions on Mon/Wed/Fri at 7 PM from Mon Nov 2, 2026: Nov 2, 4, 6, 9, 11, 13 */
function plan(overrides: Partial<StudyPlan> = {}): StudyPlan {
  const modules = [
    { title: "One", summary: "", hours: 3, done: false },
    { title: "Two", summary: "", hours: 3, done: false },
  ];
  const opts = { startDate: "2026-11-02", days: [MON, WED, FRI], sessionMinutes: 60 };
  return { version: 1, days: opts.days, session_minutes: 60, start_time: "19:00", start_date: opts.startDate, modules, sessions: schedule(modules, opts), ...overrides };
}
const dates = (p: StudyPlan) => p.sessions.map((s) => s.date.slice(5));
const roundTrip = (p: StudyPlan) => sanitizePlan(JSON.parse(JSON.stringify(p)));

describe("moving one session", () => {
  it("changes only that session, keeps the plan in date order, and stores a time only when it isn't the usual one", () => {
    const p = plan();
    const moved = moveSession(p, 0, "2026-11-05", "08:30");
    expect(dates(moved)).toEqual(["11-04", "11-05", "11-06", "11-09", "11-11", "11-13"]);
    expect(moved.sessions[1]).toEqual({ date: "2026-11-05", minutes: 60, module: 0, time: "08:30" });
    expect(moved.sessions.filter((s) => s.time)).toHaveLength(1);
    expect(p.sessions[0].date).toBe("2026-11-02"); // the original is unchanged

    const back = moveSession(moved, 1, "2026-11-02", "19:00");
    expect(back).toEqual(p);
  });

  it("puts two sessions on the same day in time order", () => {
    const p = moveSession(plan(), 1, "2026-11-02", "08:00");
    expect(p.sessions.slice(0, 2).map((s) => sessionTime(p, s))).toEqual(["08:00", "19:00"]);
    expect(nextSession(p, "2026-11-02")?.time).toBe("08:00");
  });

  it("refuses checked-in sessions and nonsense", () => {
    const p = setSessionStatus(plan(), 0, "done").plan;
    expect(moveSession(p, 0, "2026-11-20", "10:00")).toBe(p);
    expect(moveSession(p, 99, "2026-11-20", "10:00")).toBe(p);
    expect(moveSession(p, 1, "soon", "10:00")).toBe(p);
    expect(moveSession(p, 1, "2026-11-20", "25:00")).toBe(p);
  });
});

describe("a time for each weekday", () => {
  it("uses the session's own time, then its weekday's, then the plan's", () => {
    const p = plan({ day_times: { "3": "07:00" } });
    expect(p.sessions.slice(0, 3).map((s) => sessionTime(p, s))).toEqual(["19:00", "07:00", "19:00"]);
    expect(sessionTime(p, { date: "2026-11-04", time: "12:15" })).toBe("12:15");
  });

  it("finds overlaps at the times sessions really happen", () => {
    const other = { name: "Spanish", plan: plan({ day_times: { "3": "07:00" } }) };
    const mine = schedule([{ hours: 1 }], { startDate: "2026-11-04", days: [WED], sessionMinutes: 60 });
    expect(countConflicts(mine, "19:00", [other]).count).toBe(0);
    expect(countConflicts(mine, () => "07:30", [other]).count).toBe(1);
  });

  it("changes times without moving sessions, and leaves the record of done ones alone", () => {
    const p = retime(setSessionStatus(plan(), 0, "done").plan, "18:00", { "5": "09:00", "3": "18:00", "0": "10:00" });
    expect(dates(p)).toEqual(dates(plan()));
    expect(p.day_times).toEqual({ "5": "09:00" }); // Wed is the usual time, Sunday isn't a study day
    expect(p.sessions.slice(0, 3).map((s) => sessionTime(p, s))).toEqual(["19:00", "18:00", "09:00"]);
  });
});

describe("time off", () => {
  const week = { start: "2026-11-04", end: "2026-11-08" };

  it("moves sessions in it to the next study days, and later ones only as far as needed", () => {
    const p = addDaysOff(plan(), [week], week, "2026-11-01");
    expect(dates(p)).toEqual(["11-02", "11-09", "11-11", "11-13", "11-16", "11-18"]);
    expect(p.sessions.map((s) => s.module)).toEqual([0, 0, 0, 1, 1, 1]); // still in order
    expect(p.days_off).toEqual([week]);
  });

  it("lets a gap in the plan absorb the move", () => {
    const gap = moveSession(plan(), 3, "2026-11-25", "19:00"); // nothing on Mon Nov 9
    const friday = { start: "2026-11-06", end: "2026-11-06" };
    expect(dates(addDaysOff(gap, [friday], friday, "2026-11-01"))).toEqual(["11-02", "11-04", "11-09", "11-11", "11-13", "11-25"]);
  });

  it("puts everything back when it's removed", () => {
    const p = plan();
    expect(removeDaysOff(addDaysOff(p, [week], week, "2026-11-01"), [], week, "2026-11-01")).toEqual(p);
  });

  it("leaves past, done and hand-moved sessions where they are", () => {
    const done = setSessionStatus(plan(), 0, "done").plan;
    const p = addDaysOff(done, [week], week, "2026-11-05"); // Nov 4 was already missed
    expect(dates(p)).toEqual(["11-02", "11-04", "11-09", "11-11", "11-13", "11-16"]);

    const byHand = moveSession(addDaysOff(plan(), [week], week, "2026-11-01"), 5, "2026-11-21", "10:00");
    expect(removeDaysOff(byHand, [], week, "2026-11-01").sessions.at(-1)).toMatchObject({ date: "2026-11-21", time: "10:00" });
  });

  it("doesn't start a plan early when time off before it is removed", () => {
    const before = { start: "2026-10-20", end: "2026-10-24" };
    expect(removeDaysOff(plan({ days_off: [before] }), [], before, "2026-10-15")).toEqual(plan());
  });

  it("is respected by new plans and by catching up", () => {
    const opts = { startDate: "2026-11-02", days: [MON, WED, FRI], sessionMinutes: 60, daysOff: [week] };
    expect(schedule([{ hours: 3 }], opts).map((s) => s.date)).toEqual(["2026-11-02", "2026-11-09", "2026-11-11"]);
    const caught = catchUp(plan({ days_off: [week], day_times: { "1": "06:00", "3": "07:00" } }), { today: "2026-11-03", days: [MON, FRI] });
    expect(caught.sessions.filter((s) => !s.status).map((s) => s.date.slice(5))).toEqual(["11-09", "11-13", "11-16", "11-20", "11-23", "11-27"]);
    expect(caught.day_times).toEqual({ "1": "06:00" });
    expect(caught.days_off).toEqual([week]);
  });

  it("merges overlapping ranges and shares them across plans, without finished ones", () => {
    const later = { start: "2026-11-07", end: "2026-11-12" };
    expect(mergeDaysOff([later, week])).toEqual([{ start: "2026-11-04", end: "2026-11-12" }]);
    expect(sharedDaysOff([plan({ days_off: [week] }), plan({ days_off: [week] }), plan()], "2026-11-08")).toEqual([week]);
    expect(sharedDaysOff([plan({ days_off: [week] })], "2026-11-09")).toEqual([]);
  });
});

describe("reading saved plans", () => {
  it("keeps moved times, weekday times and time off", () => {
    const p = moveSession(plan({ day_times: { "5": "09:00" }, days_off: [{ start: "2026-12-20", end: "2026-12-31" }] }), 0, "2026-11-03", "08:00");
    expect(roundTrip(p)).toEqual(p);
  });

  it("drops anything malformed but keeps the plan", () => {
    const p = roundTrip({
      ...plan(),
      day_times: { "1": "99:00", "3": 5, "9": "08:00", "0": "08:00" } as never,
      days_off: [{ start: "2026-12-31", end: "2026-12-01" }, { start: "x", end: "y" }, null, { start: "2026-01-01", end: "9999-01-01" }] as never,
      sessions: plan().sessions.map((s) => ({ ...s, time: "late" })),
    });
    expect(p).toEqual(plan());
  });
});

describe("catching up before a plan has started", () => {
  it("keeps its start date", () => {
    expect(catchUp(plan(), { today: "2026-10-20" }).sessions[0].date).toBe("2026-11-02");
  });
});
