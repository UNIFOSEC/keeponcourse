// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../src/app";
import { PLAN_LIMITS, type PlanModule, type StudyPlan } from "../src/plan";
import { addToNotes, listNames, quizModules, quizRequest, type QuizQuestion } from "../src/quiz";
import type { Course } from "../src/types";
import { canQuiz, createQuizDialog, quizChip } from "../src/ui/quizDialog";

const TODAY = "2026-11-04";
const mod = (title: string, extra: Partial<PlanModule> = {}): PlanModule => ({ title, summary: "", hours: 2, done: false, ...extra });
const exam = (date = "2026-11-14", extra: Partial<PlanModule> = {}) => mod("Review for Grade 3", { due: { kind: "exam", title: "Grade 3", date }, ...extra });
const makePlan = (modules: PlanModule[], sessions: [string, number][] = []): StudyPlan => ({
  version: 1, days: [1, 3, 5], session_minutes: 60, start_time: "19:00", start_date: "2026-11-02", modules, sessions: sessions.map(([date, module]) => ({ date, module, minutes: 60 })),
});
const makeCourse = (plan: StudyPlan, id = 1): Course => ({ id, name: "Piano", description: "Learn piano", target_date: "2026-12-01", status: "In Progress", created_at: "", plan }) as Course;
const questions = (n = 2): QuizQuestion[] => Array.from({ length: n }, (_, i) => ({ question: `Question ${i}?`, options: ["no", "yes", "maybe"], answer: 1, explanation: `Because ${i}.`, topic: 0 }));

describe("what a quiz covers", () => {
  it("is the module itself", () => expect(quizModules(makePlan([mod("A"), mod("B")]), 1, TODAY)).toEqual([1]));

  it("is the course up to an exam", () => {
    const plan = makePlan([mod("Done", { done: true }), mod("Before"), mod("After"), exam()], [["2026-11-06", 1], ["2026-11-16", 2], ["2026-11-13", 3]]);
    expect(quizModules(plan, 3, TODAY)).toEqual([0, 1]);
    // Nothing planned before it: the whole course
    expect(quizModules(makePlan([mod("A"), mod("B"), exam()], [["2026-11-20", 0]]), 2, TODAY)).toEqual([0, 1]);
  });

  it("is nothing for deadlines and past exams", () => {
    const essay = mod("Work on Essay", { due: { kind: "deadline", title: "Essay", date: "2026-11-20" } });
    expect(quizModules(makePlan([mod("A"), essay]), 1, TODAY)).toEqual([]);
    expect(quizModules(makePlan([mod("A"), exam("2026-11-03")]), 1, TODAY)).toEqual([]);
    expect(quizModules(makePlan([mod("A"), exam(TODAY)]), 1, TODAY)).toEqual([0]);
    expect(quizModules(makePlan([mod("A")]), 7, TODAY)).toEqual([]);
  });

  it("sends notes only when asked, and links never", () => {
    const plan = makePlan([mod("A", { notes: "secret a", links: [{ url: "https://private.example/" }] }), exam("2026-11-14", { notes: "secret exam" })]);
    const without = JSON.stringify(quizRequest(makeCourse(plan), plan, 1, [0], false, []));
    expect(without).not.toMatch(/secret|private/);
    const request = quizRequest(makeCourse(plan), plan, 1, [0], true, ["Old?"]);
    expect(request).toMatchObject({ exam: { title: "Grade 3", notes: "secret exam" }, topics: [{ title: "A", notes: "secret a" }], avoid: ["Old?"] });
    expect(JSON.stringify(request)).not.toContain("private");
  });
});

describe("addToNotes", () => {
  it("adds after what's there", () => {
    expect(addToNotes("Mine", "From a quiz:", questions(2))).toEqual({ notes: "Mine\n\nFrom a quiz:\nQ: Question 0?\nA: yes\nQ: Question 1?\nA: yes", added: 2 });
    expect(addToNotes(undefined, "From a quiz:", questions(1)).notes).toBe("From a quiz:\nQ: Question 0?\nA: yes");
  });
  it("never cuts notes short or goes over the limit", () => {
    const before = "x".repeat(PLAN_LIMITS.notes - 50);
    const { notes, added } = addToNotes(before, "From a quiz:", questions(3));
    expect(added).toBe(1);
    expect(notes.startsWith(before)).toBe(true);
    expect(notes.length).toBeLessThanOrEqual(PLAN_LIMITS.notes);
    expect(addToNotes("x".repeat(PLAN_LIMITS.notes), "h", questions(1)).added).toBe(0);
  });
});

it("lists names", () => expect([[], ["A"], ["A", "B"], ["A", "B", "C"]].map(listNames)).toEqual(["", "A", "A and B", "A, B and C"]));

it("isn't offered when Coach isn't set up", () => {
  const course = makeCourse(makePlan([mod("A"), exam("2999-01-01")]));
  expect(canQuiz(course, 0)).toBe(false);
  expect(quizChip(course, 1)).toBeNull();
});

describe("the quiz window", () => {
  beforeEach(() => document.body.replaceChildren());

  function setup(modules = [mod("Scales", { notes: "C major" }), mod("Songs")]) {
    const course = makeCourse(makePlan(modules));
    const app = {
      courses: [course],
      store: { kind: "demo" },
      account: { state: { status: "signed-out" } },
      update: vi.fn(async (id: number, patch: Partial<Course>) => Object.assign(app.courses.find((c) => c.id === id)!, patch)),
    };
    const coach = { configured: true, usage: { limit: 15, remaining: 9, signedIn: false }, quiz: vi.fn(async (_request: unknown) => questions(2)), refreshUsage: vi.fn(async () => {}), subscribe: () => () => {} };
    const quiz = createQuizDialog(app as unknown as App, coach as never);
    document.body.append(quiz.el);
    const click = async (name: string) => {
      const found = [...quiz.el.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim().startsWith(name));
      if (!found) throw new Error(`No "${name}" in: ${quiz.el.textContent}`);
      found.click();
      await new Promise((r) => setTimeout(r));
    };
    return { app, coach, course, click, open: (i = 0) => quiz.open(app.courses[0], i), el: quiz.el, text: () => quiz.el.textContent ?? "" };
  }

  it("asks, marks, explains and scores", async () => {
    const t = setup();
    t.open();
    expect(t.text()).toContain("Uses 1 Coach message (9 left today)");
    await t.click("Start");
    expect(t.text()).toContain("Question 1 of 2");
    expect(t.text()).not.toContain("Because 0.");
    await t.click("yes");
    expect(t.text()).toContain("That's right.Because 0.");
    await t.click("no"); // too late to change it
    await t.click("Next");
    await t.click("maybe");
    expect(t.text()).toContain("Not quite.Because 1.");
    await t.click("See your score");
    expect(t.text()).toContain("1 of 2 right");
    expect(t.el.querySelectorAll(".quiz-missed li")).toHaveLength(1);

    await t.click("Save to my notes");
    expect(t.app.courses[0].plan!.modules[0].notes).toMatch(/^C major\n\nFrom a quiz on .+:\nQ: Question 1\?\nA: yes$/);
    expect(t.text()).toContain("In your notes");
    expect(t.coach.quiz).toHaveBeenCalledTimes(1);
  });

  it("leaves notes out unless the box is ticked", async () => {
    const t = setup();
    t.open();
    const box = t.el.querySelector<HTMLInputElement>("#quiz-notes")!;
    expect(box.checked).toBe(false);
    await t.click("Start");
    expect(JSON.stringify(t.coach.quiz.mock.calls[0][0])).not.toContain("C major");
  });

  it("carries on where it was after closing, and asks new questions next time", async () => {
    const t = setup();
    t.open();
    await t.click("Start");
    await t.click("yes");
    await t.click("Next");
    await t.click("Close");
    t.open();
    expect(t.text()).toContain("Question 2 of 2");
    await t.click("yes");
    await t.click("See your score");
    expect(t.text()).toContain("2 of 2 right");
    expect(t.text()).not.toContain("Save to my notes");
    await t.click("New quiz");
    await t.click("Start");
    expect(t.coach.quiz.mock.calls[1][0]).toMatchObject({ avoid: ["Question 0?", "Question 1?"] });
  });

  it("keeps a quiz that arrives after the window was closed", async () => {
    const t = setup();
    let finish!: (q: QuizQuestion[]) => void;
    t.coach.quiz.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    t.open();
    await t.click("Start");
    await t.click("Close");
    finish(questions(2));
    await new Promise((r) => setTimeout(r));
    t.open();
    expect(t.text()).toContain("Question 1 of 2");
    expect(t.coach.quiz).toHaveBeenCalledTimes(1);
  });

  it("says what went wrong and lets you try again", async () => {
    const t = setup();
    t.coach.quiz.mockRejectedValueOnce(new Error("You've used today's messages."));
    t.open();
    await t.click("Start");
    expect(t.el.querySelector('[role="alert"]')!.textContent).toBe("You've used today's messages.");
    await t.click("Try again");
    expect(t.text()).toContain("Question 1 of 2");
  });

  it("doesn't mix up quizzes of different modules or accounts", async () => {
    const t = setup();
    t.open(0);
    await t.click("Start");
    await t.click("Close");
    t.open(1);
    expect(t.text()).toContain("Start");
    expect(t.text()).not.toContain("Question 1");
    await t.click("Start");
    await t.click("Close");
    t.app.account.state = { status: "signed-in", userId: "someone" } as never;
    t.open(1);
    expect(t.text()).not.toContain("Question 1");
  });

  it("won't save over notes that are full", async () => {
    const t = setup([mod("Scales", { notes: "x".repeat(PLAN_LIMITS.notes) })]);
    t.open();
    await t.click("Start");
    await t.click("no");
    await t.click("Next");
    await t.click("no");
    await t.click("See your score");
    await t.click("Save to my notes");
    expect(t.app.update).not.toHaveBeenCalled();
    expect(t.text()).toContain("Your notes are full.");
  });
});
