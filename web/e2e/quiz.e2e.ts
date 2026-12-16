import { expect, test } from "./fixtures";

/** "Quiz me": on a module from the course panel, and on an exam's review. Coach's answer is scripted. */

test("take a quiz on a module and an exam, and keep what was missed", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (m) => m.type() === "error" && /Content Security Policy/i.test(m.text()) && problems.push(m.text()));
  const requests: { topics: { title: string; notes?: string }[]; avoid: string[]; exam?: { title: string } }[] = [];
  await page.route(/workers\.dev|supabase\.co/, (route) => route.abort());
  await page.route(/workers\.dev\/quiz$/, async (route) => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Expose-Headers": "X-Coach-Limit, X-Coach-Remaining", "X-Coach-Limit": "15", "X-Coach-Remaining": "12" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const body = route.request().postDataJSON();
    requests.push(body);
    const questions = Array.from({ length: 5 }, (_, i) => ({
      question: i === 0 ? "Which major scale uses only the white keys of the piano?" : `In which scale would you play sharp number ${i}?`,
      options: ["C major", "G major", "D major, which has two sharps and is often taught right after G major", "A major"],
      answer: 0,
      explanation: "C major has no sharps or flats, so every note is a white key.",
      topic: i % body.topics.length,
    }));
    return route.fulfill({ headers, json: { questions } });
  });
  await page.clock.setFixedTime(new Date("2026-11-04T10:00:00-05:00"));
  await page.addInitScript(() => {
    localStorage.setItem("koc.visited", "1");
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    const modules: object[] = ["Scales", "Songs"].map((title) => ({ title, summary: "", hours: 2, done: false, notes: title === "Scales" ? "Both hands." : undefined }));
    modules.push({ title: "Review for Grade 3", summary: "", hours: 1, done: false, due: { kind: "exam", title: "Grade 3", date: "2026-11-14" } });
    const sessions = [["2026-11-04", 2], ["2026-11-06", 0], ["2026-11-09", 1], ["2026-11-16", 1]].map(([date, module]) => ({ date, minutes: 60, module }));
    const plan = { version: 1, days: [1, 3, 5], session_minutes: 60, start_time: "19:00", start_date: "2026-11-04", modules, sessions };
    localStorage.setItem("cch.demo.courses.v2", JSON.stringify([{ id: 1, name: "Piano", description: "d", target_date: "2026-11-20", status: "In Progress", created_at: "2026-01-01 00:00:00", plan }]));
  });
  const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.goto("./#/");
  const quiz = page.getByRole("dialog", { name: "Quiz me" });

  // Today's review session offers a quiz on everything before the exam
  const today = page.getByRole("region", { name: "Today's study" });
  await page.screenshot({ path: info.outputPath("overview.png") });
  await today.getByRole("button", { name: "Quiz me for Grade 3" }).first().click();
  await expect(quiz.getByText("Covers 2 modules: Scales and Songs.")).toBeVisible();
  await expect(quiz.getByLabel("Use my notes too")).not.toBeChecked();
  await page.screenshot({ path: info.outputPath("start.png") });
  await quiz.getByRole("button", { name: "Start" }).click();
  await expect(quiz.getByRole("heading", { name: /white keys/ })).toBeFocused();
  await page.screenshot({ path: info.outputPath("question.png") });
  await quiz.getByRole("button", { name: "G major", exact: true }).click();
  await expect(quiz.getByText("Not quite.", { exact: true })).toBeVisible();
  await expect(quiz.getByRole("button", { name: "Next" })).toBeFocused();
  await page.screenshot({ path: info.outputPath("wrong.png") });
  for (let i = 1; i < 5; i++) {
    await page.keyboard.press("Enter");
    await expect(quiz.getByText(`Question ${i + 1} of 5`)).toBeVisible();
    await quiz.getByRole("button", { name: "C major", exact: true }).click();
  }
  await quiz.getByRole("button", { name: "See your score" }).click();
  await expect(quiz.getByRole("heading", { name: "4 of 5 right" })).toBeVisible();
  await expect(quiz.getByText("To review: Scales.")).toBeVisible();
  await quiz.getByRole("button", { name: "Save to my notes" }).click();
  await expect(quiz.locator(".quiz-saved")).toHaveText("In your notes");
  await page.screenshot({ path: info.outputPath("results.png") });
  await quiz.getByRole("button", { name: "Done" }).click();
  await expect(quiz).toBeHidden();
  await noSideScroll();

  // The missed question is in the exam's notes, after a reload too
  await page.reload();
  await today.getByRole("button", { name: 'Notes for "Review for Grade 3"' }).click();
  const notes = page.getByRole("dialog", { name: "Links and notes" });
  await expect(notes.getByLabel("Notes")).toHaveValue(/From a quiz on .*:\nQ: Which major scale uses only the white keys of the piano\?\nA: C major$/);
  await notes.getByRole("button", { name: "Close" }).click();

  // A module's own quiz, this time with its notes
  await today.getByRole("button", { name: /^Review for Grade 3/ }).click();
  await page.getByRole("button", { name: 'Quiz me on "Scales"' }).click();
  await page.screenshot({ path: info.outputPath("panel.png") });
  await quiz.getByLabel("Use my notes too").check();
  await quiz.getByRole("button", { name: "Start" }).click();
  await expect(quiz.getByText("Question 1 of 5")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(quiz).toBeHidden();
  const opener = page.getByRole("button", { name: 'Quiz me on "Scales"' });
  await expect(opener).toBeFocused();
  await page.screenshot({ path: info.outputPath("checklist.png") });

  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ exam: { title: "Grade 3" }, topics: [{ title: "Scales" }, { title: "Songs" }] });
  expect(JSON.stringify(requests[0])).not.toContain("Both hands.");
  expect(requests[1]).toMatchObject({ topics: [{ title: "Scales", notes: "Both hands." }] });
  expect(problems).toEqual([]);
});
