import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCourses } from "../src/data/seed";
import { sanitizePlan } from "../src/plan";

/** The demo is dated from today, so it has to make sense whatever day someone opens it. */
describe("demo study plan", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([0, 1, 2, 3, 4, 5, 6])("works on weekday %i", (day) => {
    vi.setSystemTime(new Date(2026, 11, 13 + day, 12)); // Dec 13, 2026 is a Sunday
    const planned = seedCourses().filter((c) => c.plan);
    expect(planned.map((c) => c.name)).toEqual(["AI Fundamentals"]);
    const plan = planned[0].plan!;
    const exam = plan.modules.find((m) => m.due)!.due!;
    // Everything is studied before the exam, and nothing in it is thrown away as invalid
    expect(plan.sessions.every((s) => s.date < exam.date)).toBe(true);
    expect(plan.sessions.filter((s) => s.status === "done").length).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(sanitizePlan(plan)))).toEqual(JSON.parse(JSON.stringify(plan)));
  });
});
