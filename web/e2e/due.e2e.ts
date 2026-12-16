import { expect, test } from "./fixtures";

/** An exam with review sessions, and a deadline. The clock is fixed at Wed Nov 4, 2026, 10 AM; "Piano" is studied Mon/Wed/Fri. */

test("add an exam and a deadline, see them everywhere, rebuild, and remove", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.route(/workers\.dev|supabase\.co/, (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-04T10:00:00-05:00"));
  await page.addInitScript(() => {
    localStorage.setItem("koc.visited", "1");
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    const modules = ["Scales", "Songs"].map((title) => ({ title, summary: "", hours: 3, done: false }));
    const sessions = ["2026-11-04", "2026-11-06", "2026-11-09", "2026-11-11", "2026-11-13", "2026-11-16"].map((date, i) => ({ date, minutes: 60, module: Math.floor(i / 3) }));
    const plan = { version: 1, days: [1, 3, 5], session_minutes: 60, start_time: "19:00", start_date: "2026-11-04", modules, sessions };
    localStorage.setItem("cch.demo.courses.v2", JSON.stringify([{ id: 1, name: "Piano", description: "d", target_date: "2026-12-14", status: "In Progress", created_at: "2026-01-01 00:00:00", plan }]));
  });
  const plan = () => page.evaluate(() => JSON.parse(localStorage.getItem("cch.demo.courses.v2")!)[0].plan);
  const days = async (module: number) => (await plan()).sessions.filter((s: { module: number }) => s.module === module).map((s: { date: string }) => s.date.slice(5));
  const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // From the Calendar
  await page.goto("./#/calendar");
  await page.getByRole("button", { name: "Add an exam or deadline" }).click();
  const dialog = page.getByRole("dialog", { name: /exam|deadline/i });
  await dialog.getByLabel("Name").fill("Grade 3");
  await dialog.getByLabel("Date").fill("2026-11-14");
  await dialog.getByLabel("Time (optional)").fill("09:30");
  await dialog.getByLabel("Review sessions before it").selectOption("2");
  await expect(dialog.getByText(/2 review sessions: Wed, Nov 11 · Fri, Nov 13/)).toBeVisible();
  await expect(dialog.getByText(/come after the exam/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("dialog.png") });
  await dialog.getByLabel("Name").press("Enter");
  await expect(dialog).toBeHidden();
  expect(await days(2)).toEqual(["11-11", "11-13"]);
  expect(await days(1)).toEqual(["11-16", "11-18", "11-20"]);
  await page.getByRole("gridcell", { name: /Nov 14.*exam: Grade 3/ }).click();
  await expect(page.locator(".cal-day").getByRole("button", { name: /^Exam: Grade 3/ })).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("calendar.png"), fullPage: true });

  // A review is a session like any other, labelled with its exam
  await page.getByRole("gridcell", { name: /Nov 11/ }).click();
  await expect(page.locator(".cal-day")).toContainText("Review for Grade 3");
  await expect(page.locator(".cal-day")).toContainText(/Exam Sat, Nov 14/);

  // On the Overview, and a deadline from the course panel
  await page.goto("./#/");
  const today = page.getByRole("region", { name: "Today's study" });
  await expect(today.getByText("In 10 days")).toBeVisible();
  await today.getByRole("button", { name: /^Scales/ }).click();
  await expect(page.getByText("0 of 2 modules")).toBeVisible();
  await page.getByRole("button", { name: "Add an exam or deadline" }).click();
  await dialog.getByRole("button", { name: "Deadline", exact: true }).click();
  await dialog.getByLabel("Name").fill("Record a piece");
  await dialog.getByLabel("Date").fill("2026-11-06");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toBeHidden();
  const panel = page.locator("dialog.sheet");
  await panel.getByRole("button", { name: /^Deadline: Record a piece/ }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("panel.png") });
  await panel.getByRole("button", { name: 'Mark "Record a piece" done' }).click();
  await expect(panel.getByRole("button", { name: 'Reopen "Record a piece"' })).toBeVisible();

  // Rebuilding with the same modules keeps both, with the reviews still before the exam
  await panel.getByRole("button", { name: "Rebuild" }).click();
  await page.getByRole("button", { name: "Edit the current modules" }).click();
  await expect(page.getByLabel("Module 2 title")).toHaveValue("Songs");
  await expect(page.getByLabel("Module 3 title")).toHaveCount(0);
  await expect(page.getByText("Keeps your exams and deadlines: Grade 3, Record a piece.")).toBeVisible();
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.getByText(/Study plan saved/)).toBeVisible();
  expect(await days(2)).toEqual(["11-11", "11-13"]);
  expect((await plan()).modules[3].done).toBe(true);

  // Removing the exam gives its days back, and can be undone
  await page.getByRole("button", { name: /^Exam: Grade 3/ }).first().click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Removed: Grade 3")).toBeVisible();
  expect((await plan()).modules).toHaveLength(3);
  expect(await days(1)).toEqual(expect.arrayContaining(["11-13"]));
  await page.locator(".toast", { hasText: "Removed: Grade 3" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: /^Exam: Grade 3/ }).first()).toBeVisible();
  await page.goto("./#/");
  await expect(today.getByText("Coming up")).toBeVisible();
  await noSideScroll();
  await today.getByText("Coming up").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("overview.png") });
  expect(problems).toEqual([]);
});
