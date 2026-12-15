import { expect, test, type Page } from "./fixtures";

/**
 * Moving a session, a time for each weekday, and time off. The clock is fixed
 * at Wed Nov 4, 2026, 10 AM; "Piano" has sessions on Mon/Wed/Fri at 7 PM.
 */

const DAYS = ["2026-11-02", "2026-11-04", "2026-11-06", "2026-11-09", "2026-11-11", "2026-11-13"];

const problems = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const found: string[] = [];
  problems.set(page, found);
  page.on("pageerror", (error) => found.push(error.message));
  await page.route(/workers\.dev|supabase\.co/, (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-04T10:00:00-05:00"));
  await page.addInitScript((days) => {
    localStorage.setItem("koc.visited", "1");
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    const modules = ["Scales", "Songs"].map((title) => ({ title, summary: "", hours: 3, done: false }));
    const sessions = days.map((date, i) => ({ date, minutes: 60, module: Math.floor(i / 3), ...(i === 0 ? { status: "done" } : {}) }));
    const plan = { version: 1, days: [1, 3, 5], session_minutes: 60, start_time: "19:00", start_date: days[0], modules, sessions };
    localStorage.setItem("cch.demo.courses.v2", JSON.stringify([{ id: 1, name: "Piano", description: "d", target_date: "2026-11-14", status: "In Progress", created_at: "2026-01-01 00:00:00", plan }]));
  }, DAYS);
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "no sideways scrolling").toBeLessThanOrEqual(0);
});

const savedPlan = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("cch.demo.courses.v2")!)[0].plan);

test("move today's session to another day and time, see overlaps, and undo", async ({ page }) => {
  await page.goto("./#/");
  const today = page.getByRole("region", { name: "Today's study" });
  await today.getByRole("button", { name: /^Move "Scales"/ }).click();

  const dialog = page.getByRole("dialog", { name: "Move session" });
  await expect(dialog.getByLabel("Day", { exact: true })).toHaveValue("2026-11-05"); // tomorrow, by default
  // Friday 7:30 PM overlaps Friday's own session
  await dialog.getByLabel("Day", { exact: true }).fill("2026-11-06");
  await dialog.getByLabel("Time", { exact: true }).fill("19:30");
  await expect(dialog.getByText("That overlaps another session of this course.")).toBeVisible();
  await dialog.getByRole("button", { name: /^Use 8:00/ }).click();
  await expect(dialog.getByText(/overlaps/)).toHaveCount(0);
  await dialog.getByLabel("Day", { exact: true }).fill("2026-11-03");
  await expect(dialog.getByText("Pick today or a later day.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Move session" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Tomorrow" }).click();
  await dialog.getByLabel("Time", { exact: true }).fill("08:30");
  await dialog.getByRole("button", { name: "Move session" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByText("Session moved to Thu, Nov 5 at 8:30 AM")).toBeVisible();
  await expect(today.getByText("No study sessions today.")).toBeVisible();
  expect((await savedPlan(page)).sessions[1]).toEqual({ date: "2026-11-05", minutes: 60, module: 0, time: "08:30" });

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(today.getByText(/7:00 PM/)).toBeVisible();
  expect((await savedPlan(page)).sessions[1]).toEqual({ date: "2026-11-04", minutes: 60, module: 0 });
});

test("give each weekday its own time without moving any session", async ({ page }) => {
  await page.goto("./#/calendar");
  await page.getByRole("button", { name: /Scales.*Piano/ }).first().click();
  await page.getByRole("button", { name: "Change schedule" }).click();
  const dialog = page.getByRole("dialog", { name: /Change the schedule for/ });
  await dialog.getByLabel("Different times on different days").check();
  await dialog.getByLabel("Friday time").fill("07:15");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Study times updated")).toBeVisible();

  const plan = await savedPlan(page);
  expect(plan.day_times).toEqual({ "5": "07:15" });
  expect(plan.sessions.map((s: { date: string }) => s.date)).toEqual(DAYS);
});

test("take time off: sessions move past it, the calendar shows it, and removing it puts them back", async ({ page }) => {
  await page.goto("./#/calendar");
  await page.getByRole("button", { name: "Time off" }).click();
  const dialog = page.getByRole("dialog", { name: "Time off" });
  await dialog.getByLabel("First day off").fill("2026-11-05");
  await dialog.getByLabel("Last day off").fill("2026-11-10");
  await expect(dialog.getByText(/4 sessions move, finishing Nov 18, 2026/)).toBeVisible();
  await expect(dialog.getByText("4 days after your target date")).toBeVisible();
  await dialog.getByRole("button", { name: "Add time off" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByRole("gridcell", { name: /Nov 9, 2026: no sessions, time off/ })).toBeVisible();
  let plan = await savedPlan(page);
  expect(plan.days_off).toEqual([{ start: "2026-11-05", end: "2026-11-10" }]);
  expect(plan.sessions.map((s: { date: string }) => s.date)).toEqual(["2026-11-02", "2026-11-04", "2026-11-11", "2026-11-13", "2026-11-16", "2026-11-18"]);

  await page.getByRole("button", { name: "Time off", exact: true }).click();
  await dialog.getByRole("button", { name: /^Remove time off/ }).click();
  await expect(dialog.getByRole("listitem")).toHaveCount(0);
  plan = await savedPlan(page);
  expect(plan.days_off).toBeUndefined();
  expect(plan.sessions.map((s: { date: string }) => s.date)).toEqual(DAYS);
});

test("a new plan skips time off and can use a time for each day", async ({ page }) => {
  await page.goto("./#/calendar");
  await page.getByRole("button", { name: "Time off" }).click();
  const off = page.getByRole("dialog", { name: "Time off" });
  await off.getByLabel("First day off").fill("2026-11-06");
  await off.getByLabel("Last day off").fill("2026-11-06");
  await off.getByRole("button", { name: "Add time off" }).click();

  await page.getByRole("button", { name: "Import syllabus" }).first().click();
  const wizard = page.getByRole("dialog");
  await page.getByRole("button", { name: "Add modules myself" }).click();
  await wizard.getByLabel("Course name").fill("Drawing");
  await wizard.getByLabel("Description").fill("Learn to draw");
  await wizard.getByLabel("Module 1 title").fill("Lines");
  await wizard.getByLabel("Start on").fill("2026-11-05");
  await expect(wizard.getByText("Skips your time off: Fri, Nov 6.")).toBeVisible();
  await expect(wizard.getByText(/overlap.* with Piano/)).toBeVisible();
  await wizard.getByLabel("Different times on different days").check();
  await wizard.getByLabel("Monday time").fill("12:00");
  await wizard.getByLabel("Wednesday time").fill("13:00");
  await wizard.getByLabel("Friday time").fill("14:00");
  await expect(wizard.getByText(/overlap.* with Piano/)).toHaveCount(0);
  await wizard.getByRole("button", { name: "Create course with plan" }).click();
  await expect(page.getByText(/Study plan saved/)).toBeVisible();
  const plan = await page.evaluate(() => JSON.parse(localStorage.getItem("cch.demo.courses.v2")!).find((c: { name: string }) => c.name === "Drawing").plan);
  expect(plan.day_times).toEqual({ "1": "12:00", "3": "13:00", "5": "14:00" });
  expect(plan.sessions[0].date).toBe("2026-11-09");
});
