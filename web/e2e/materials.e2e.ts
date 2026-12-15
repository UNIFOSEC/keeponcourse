import { expect, test } from "./fixtures";

/** Links and notes on a module: added in the course panel, used on the Overview, the Calendar and in the focus timer. */

test("add links and notes to a module and use them while studying", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (m) => m.type() === "error" && /Content Security Policy/i.test(m.text()) && problems.push(m.text()));
  await page.route(/workers\.dev|supabase\.co/, (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-04T10:00:00-05:00"));
  await page.addInitScript(() => {
    localStorage.setItem("koc.visited", "1");
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    const modules = ["Scales", "Songs"].map((title) => ({ title, summary: "", hours: 3, done: false }));
    const sessions = ["2026-11-04", "2026-11-06", "2026-11-09", "2026-11-11"].map((date, i) => ({ date, minutes: 60, module: Math.floor(i / 2) }));
    const plan = { version: 1, days: [1, 3, 5], session_minutes: 60, start_time: "19:00", start_date: "2026-11-04", modules, sessions };
    localStorage.setItem("cch.demo.courses.v2", JSON.stringify([{ id: 1, name: "Piano", description: "d", target_date: "2026-11-14", status: "In Progress", created_at: "2026-01-01 00:00:00", plan }]));
  });
  const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.goto("./#/");
  const today = page.getByRole("region", { name: "Today's study" });
  await today.getByRole("button", { name: /^Scales/ }).click();
  await page.getByRole("button", { name: 'Add links and notes for "Scales"' }).click();

  const dialog = page.getByRole("dialog", { name: "Links and notes" });
  await dialog.getByLabel("Link 1 address").fill("example.com/scales");
  await dialog.getByLabel("Link 1 name").fill("Lecture 3");
  await dialog.getByRole("button", { name: "Add link" }).click();
  await dialog.getByLabel("Link 2 address").fill("javascript:alert(1)");
  // Enter saves this dialog, not the course form underneath
  await dialog.getByLabel("Link 2 address").press("Enter");
  await expect(dialog.getByText(/That link doesn't look right/)).toBeVisible();
  await dialog.getByRole("button", { name: "Remove link 2" }).click();
  await dialog.getByLabel("Notes").fill("C major, both hands.\nStart at 60 bpm.");
  await page.screenshot({ path: info.outputPath("dialog.png") });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const edit = page.getByRole("button", { name: 'Edit links and notes for "Scales"' });
  await expect(edit).toBeFocused();
  await page.screenshot({ path: info.outputPath("panel.png") });
  await page.getByRole("button", { name: "Close" }).first().click();

  const link = today.getByRole("link", { name: /Lecture 3/ });
  await expect(link).toHaveAttribute("href", "https://example.com/scales");
  await expect(link).toHaveAttribute("target", "_blank");
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("overview.png") });

  // In the focus timer, and editable there
  await today.getByRole("button", { name: /^Start a focus timer/ }).click();
  const focus = page.getByRole("dialog", { name: "Scales" });
  await expect(focus.getByRole("link", { name: /Lecture 3/ })).toBeVisible();
  await expect(focus.getByRole("region", { name: "Your notes" })).toContainText("Start at 60 bpm.");
  await focus.getByRole("button", { name: "Edit links and notes" }).click();
  await dialog.getByLabel("Notes").fill("Got to 72 bpm.");
  // Escape asks before losing changes, and the timer stays open behind it
  await page.keyboard.press("Escape");
  await expect(dialog.getByText("You have changes that aren't saved.")).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(focus.getByRole("region", { name: "Your notes" })).toHaveText("Got to 72 bpm.");
  await page.screenshot({ path: info.outputPath("focus.png") });
  await focus.getByRole("button", { name: "Finish and check in" }).click();

  // Kept after the check-in and a reload, and shown on the day in the Calendar
  await page.reload();
  await page.goto("./#/calendar");
  await page.getByRole("button", { name: "Notes for \"Scales\"" }).click();
  await expect(dialog.getByLabel("Notes")).toHaveValue("Got to 72 bpm.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await noSideScroll();

  // Rebuilding keeps them, and says when they would be lost
  await page.goto("./#/");
  await page.getByRole("region", { name: "Today's study" }).getByRole("button", { name: /^Scales/ }).click();
  await page.getByRole("button", { name: "Rebuild" }).click();
  await page.getByRole("button", { name: "Edit the current modules" }).click();
  await expect(page.getByLabel("Module 1 title")).toHaveValue("Scales");
  await expect(page.getByText(/Saving removes your links/)).toBeHidden();
  await page.getByRole("button", { name: "Remove module 1" }).click();
  await expect(page.getByText(/Saving removes your links and notes for “Scales”/)).toBeVisible();

  expect(problems).toEqual([]);
});
