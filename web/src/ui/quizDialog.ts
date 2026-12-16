import { errorMessage, type App } from "../app";
import type { CoachSession } from "../coach/session";
import { formatDay, todayISO } from "../dates";
import { materialsFit, setMaterials } from "../plan";
import { addToNotes, listNames, modulesAfter, quizHasNotes, quizModules, quizRequest, type QuizQuestion } from "../quiz";
import type { Course } from "../types";
import { cx, h, setChildren } from "./dom";
import { icon } from "./icons";
import { toast } from "./toast";

/**
 * "Quiz me": five multiple-choice questions from Coach on a module, or on
 * everything before an exam. A quiz uses one message from the daily allowance,
 * so closing the window doesn't lose it: opening the same one again carries on
 * (until another module's quiz is opened, or the tab is closed).
 */

type Coach = Pick<CoachSession, "configured" | "quiz" | "usage" | "refreshUsage" | "subscribe">;

interface Quiz {
  key: string;
  courseId: number;
  index: number;
  /** The module's title, to find it again if the plan changes */
  title: string;
  topics: string[];
  withNotes: boolean;
  questions: QuizQuestion[];
  /** Chosen option per question, in order */
  answers: number[];
  /** The question on screen; questions.length is the results */
  at: number;
  loading: boolean;
  error: string;
  asked: string[];
  /** What was saved to the notes, once it was */
  saved: string;
}

let controller: ReturnType<typeof createQuizDialog> | null = null;
let available = false;

/** Sets up the window once, when the app starts. Without Coach there are no quizzes. */
export function initQuiz(app: App, coach: Coach): void {
  if (controller || !coach.configured) return;
  controller = createQuizDialog(app, coach);
  available = true;
  document.body.append(controller.el);
}

export function openQuiz(course: Course, index: number): void {
  controller?.open(course, index);
}

/** Whether "Quiz me" makes sense here: Coach is connected and there's something to ask about. */
export const canQuiz = (course: Course, index: number) => available && Boolean(course.plan && quizModules(course.plan, index).length);

/** The "Quiz me" chip on exam reviews, wherever their sessions and dates are shown. */
export function quizChip(course: Course, index: number): HTMLElement | null {
  const due = course.plan?.modules[index]?.due;
  if (!due || !canQuiz(course, index)) return null;
  return h(
    "button",
    { class: "material-chip", attrs: { type: "button", "aria-label": `Quiz me for ${due.title}` }, on: { click: () => openQuiz(course, index) } },
    icon("sparkles", 13),
    h("span", {}, "Quiz me"),
  );
}

export function createQuizDialog(app: App, coach: Coach) {
  let quiz: Quiz | null = null;
  let saving = false;
  let opener: HTMLElement | null = null;

  const subtitle = h("p", { class: "materials-for" });
  const body = h("div", { class: "modal-body quiz-body" });
  const foot = h("footer", { class: "modal-foot" });
  const live = h("p", { class: "sr-only", attrs: { role: "status" } });

  const dialog: HTMLDialogElement = h(
    "dialog",
    {
      class: "modal quiz-dialog",
      attrs: { "aria-labelledby": "quiz-title" },
      on: {
        click: (event) => {
          if (event.target === dialog) dialog.close();
        },
        close: () => {
          // The button that opened this was redrawn if something was saved
          const back = opener?.isConnected ? opener : opener?.id ? document.getElementById(opener.id) : null;
          back?.focus();
        },
      },
    },
    h(
      "div",
      { class: "modal-form" },
      h(
        "header",
        { class: "modal-head" },
        h("h2", { attrs: { id: "quiz-title" } }, "Quiz me"),
        h("button", { class: "icon-btn", attrs: { type: "button", "aria-label": "Close" }, on: { click: () => dialog.close() } }, icon("x", 18)),
      ),
      body,
      foot,
      live,
    ),
  );

  coach.subscribe(() => {
    // Only the message count changes here; a question on screen stays as it is
    const count = dialog.open && dialog.querySelector(".quiz-cost");
    if (count) count.textContent = costText();
  });

  const button = (label: string, run: () => void, kind = "btn-primary", iconName?: Parameters<typeof icon>[0]) =>
    h("button", { class: `btn ${kind}`, attrs: { type: "button" }, on: { click: run } }, iconName && icon(iconName, 16), h("span", {}, label));

  function costText(): string {
    const left = coach.usage?.remaining;
    return `Uses 1 Coach message${left === undefined ? "" : ` (${left} left today)`}`;
  }

  const current = () => app.courses.find((c) => c.id === quiz?.courseId);

  /** Where the quiz's module is now, in case the plan changed while the window was open. */
  function locate(): { course: Course; index: number } | null {
    const course = current();
    const modules = course?.plan?.modules;
    if (!quiz || !course || !modules) return null;
    const index = modules[quiz.index]?.title === quiz.title ? quiz.index : modules.findIndex((m) => m.title === quiz!.title);
    return index < 0 ? null : { course, index };
  }

  // ------------------------------------------------------------- screens
  function render() {
    if (!quiz) return;
    if (quiz.loading) renderLoading();
    else if (!quiz.questions.length) renderStart();
    else if (quiz.at < quiz.questions.length) renderQuestion();
    else renderResults();
    body.scrollTop = 0;
  }

  function renderStart() {
    const found = locate();
    const plan = found?.course.plan;
    if (!quiz || !found || !plan) return;
    const modules = quizModules(plan, found.index);
    const exam = plan.modules[found.index].due;
    const later = exam ? modulesAfter(plan, modules) : 0;
    const notes = h("input", {
      attrs: { type: "checkbox", id: "quiz-notes", checked: quiz.withNotes, "aria-describedby": "quiz-notes-help" },
      on: { change: () => quiz && (quiz.withNotes = notes.checked) },
    });
    setChildren(
      body,
      subtitle,
      h("p", {}, exam ? `5 multiple-choice questions on what the exam may cover, with an explanation for each answer.` : "5 multiple-choice questions on this module, with an explanation for each answer."),
      exam &&
        h(
          "p",
          { class: "muted quiz-covers" },
          `Covers ${modules.length === 1 ? "1 module" : `${modules.length} modules`}: ${listNames(modules.map((i) => plan.modules[i].title))}.`,
          later > 0 && ` Leaves out ${later === 1 ? "1 module" : `${later} modules`} planned for after the exam.`,
        ),
      quizHasNotes(plan, found.index, modules) &&
        h(
          "div",
          { class: "quiz-notes" },
          notes,
          h("label", { attrs: { for: "quiz-notes" } }, "Use my notes too"),
          h("p", { class: "muted", attrs: { id: "quiz-notes-help" } }, `Sends your notes on ${exam ? "these modules" : "this module"} to Coach for this quiz, so the questions fit what you studied.`),
        ),
      quiz.error && h("p", { class: "field-error", attrs: { role: "alert" } }, quiz.error),
    );
    setChildren(foot, h("span", { class: "muted plan-cost quiz-cost" }, costText()), h("span", { class: "spacer" }), button(quiz.error ? "Try again" : "Start", () => void start(), "btn-primary", "sparkles"));
  }

  function renderLoading() {
    setChildren(body, subtitle, h("div", { class: "quiz-loading" }, h("span", { class: "quiz-spinner", attrs: { "aria-hidden": "true" } }), h("p", {}, "Coach is writing your questions…")));
    setChildren(foot, h("span", { class: "muted" }, "You can close this. Your quiz will be here when you come back."));
    live.textContent = "Coach is writing your questions.";
  }

  function renderQuestion() {
    if (!quiz) return;
    const { questions, answers, at } = quiz;
    const q = questions[at];
    const chosen = answers[at];
    const answered = chosen !== undefined;
    const right = chosen === q.answer;
    const topic = quiz.topics.length > 1 && q.topic !== null ? quiz.topics[q.topic] : null;

    setChildren(
      body,
      h("p", { class: "quiz-progress" }, h("span", {}, `Question ${at + 1} of ${questions.length}`), topic && h("span", { class: "muted" }, topic)),
      h("h3", { class: "quiz-question", attrs: { id: "quiz-question", tabindex: -1 } }, q.question),
      h(
        "ul",
        { class: "quiz-options", attrs: { "aria-labelledby": "quiz-question" } },
        q.options.map((option, i) => {
          const state = !answered ? "" : i === q.answer ? "is-right" : i === chosen ? "is-wrong" : "is-other";
          return h(
            "li",
            {},
            h(
              "button",
              { class: cx("quiz-option", state), attrs: { type: "button", disabled: answered }, on: { click: () => answer(i) } },
              h("span", {}, option),
              state === "is-right" && [icon("check", 17), h("span", { class: "sr-only" }, " (right answer)")],
              state === "is-wrong" && [icon("x", 17), h("span", { class: "sr-only" }, " (your answer)")],
            ),
          );
        }),
      ),
      answered && h("div", { class: cx("quiz-feedback", right ? "is-right" : "is-wrong") }, h("strong", {}, right ? "That's right." : "Not quite."), q.explanation && h("p", {}, q.explanation)),
    );
    const last = at === questions.length - 1;
    setChildren(
      foot,
      h("span", { class: "muted plan-cost" }, "Written by AI, so check anything that looks off."),
      h("span", { class: "spacer" }),
      answered && button(last ? "See your score" : "Next", next),
    );
  }

  function renderResults() {
    if (!quiz) return;
    const { questions, answers, topics } = quiz;
    const missed = questions.flatMap((q, i) => (answers[i] === q.answer ? [] : [{ q, chosen: answers[i] }]));
    const score = questions.length - missed.length;
    const again = [...new Set(missed.flatMap(({ q }) => (q.topic === null ? [] : [topics[q.topic]])))];
    const cheer = !missed.length ? "You know this well." : score >= questions.length * 0.6 ? "Good going. Look over what you missed." : "Worth another look before you move on.";
    setChildren(
      body,
      subtitle,
      h("div", { class: "quiz-score" }, h("h3", { attrs: { id: "quiz-score", tabindex: -1 } }, `${score} of ${questions.length} right`), h("p", { class: "muted" }, cheer)),
      topics.length > 1 && again.length > 0 && h("p", {}, "To review: ", h("strong", {}, listNames(again)), "."),
      missed.length > 0 &&
        h(
          "ul",
          { class: "quiz-missed", attrs: { "aria-label": "Questions you missed" } },
          missed.map(({ q, chosen }) =>
            h(
              "li",
              {},
              h("strong", {}, q.question),
              h("p", { class: "quiz-yours" }, icon("x", 15), h("span", {}, h("span", { class: "sr-only" }, "You said: "), q.options[chosen])),
              h("p", { class: "quiz-right" }, icon("check", 15), h("span", {}, h("span", { class: "sr-only" }, "Right answer: "), q.options[q.answer])),
              q.explanation && h("p", { class: "muted" }, q.explanation),
            ),
          ),
        ),
      quiz.error && h("p", { class: "field-error", attrs: { role: "alert" } }, quiz.error),
    );
    setChildren(
      foot,
      missed.length > 0 &&
        (quiz.saved
          ? h("span", { class: "muted quiz-saved" }, icon("check", 15), quiz.saved)
          : button("Save to my notes", () => void save(missed.map((m) => m.q)), "btn-ghost", "fileText")),
      h("span", { class: "spacer" }),
      button("New quiz", newQuiz, "btn-secondary"),
      button("Done", () => dialog.close()),
    );
  }

  // ------------------------------------------------------------- actions
  async function start() {
    const found = locate();
    const plan = found?.course.plan;
    if (!quiz || quiz.loading) return;
    if (!found || !plan) {
      quiz.error = "This module isn't in the plan any more.";
      render();
      return;
    }
    const mine = quiz;
    const modules = quizModules(plan, found.index);
    mine.topics = modules.map((i) => plan.modules[i].title);
    mine.loading = true;
    mine.error = "";
    render();
    dialog.querySelector<HTMLElement>(".icon-btn")?.focus();
    try {
      mine.questions = await coach.quiz(quizRequest(found.course, plan, found.index, modules, mine.withNotes, mine.asked));
      mine.answers = [];
      mine.at = 0;
      mine.saved = "";
      mine.asked = [...mine.asked, ...mine.questions.map((q) => q.question)].slice(-20);
    } catch (error) {
      mine.error = errorMessage(error);
    } finally {
      mine.loading = false;
    }
    if (quiz !== mine) return; // another module's quiz was opened meanwhile
    render();
    if (!dialog.open) {
      if (mine.questions.length) toast("Your quiz is ready.", { action: { label: "Open", run: () => reopen(mine) } });
      return;
    }
    if (mine.questions.length) focusQuestion();
    else foot.querySelector<HTMLElement>(".btn-primary")?.focus();
  }

  const focusQuestion = () => {
    live.textContent = "";
    body.querySelector<HTMLElement>("h3")?.focus();
  };

  function answer(option: number) {
    if (!quiz || quiz.answers[quiz.at] !== undefined) return;
    const q = quiz.questions[quiz.at];
    quiz.answers[quiz.at] = option;
    const top = body.scrollTop;
    renderQuestion();
    body.scrollTop = top;
    body.querySelector(".quiz-feedback")?.scrollIntoView({ block: "nearest" });
    live.textContent = option === q.answer ? `That's right. ${q.explanation}` : `Not quite. The answer is ${q.options[q.answer]}. ${q.explanation}`;
    foot.querySelector<HTMLElement>(".btn-primary")?.focus();
  }

  function next() {
    if (!quiz) return;
    quiz.at++;
    render();
    focusQuestion();
  }

  /** Back to the start screen, remembering what was already asked. */
  function newQuiz() {
    if (!quiz) return;
    quiz.questions = [];
    quiz.error = "";
    render();
    foot.querySelector<HTMLElement>(".btn-primary")?.focus();
  }

  async function save(questions: QuizQuestion[]) {
    const found = locate();
    const before = found?.course.plan;
    if (!quiz || saving) return;
    const mine = quiz;
    const fail = (message: string) => {
      mine.error = message;
      render();
    };
    if (!found || !before) return fail("This module isn't in the plan any more.");
    const module = before.modules[found.index];
    const { notes, added } = addToNotes(module.notes, `From a quiz on ${formatDay(todayISO())}:`, questions);
    const plan = setMaterials(before, found.index, module.links ?? [], notes);
    if (!added || !materialsFit(plan)) return fail("Your notes are full. Shorten them, then save these.");
    saving = true;
    try {
      await app.update(found.course.id, { plan });
      // Said in the window itself: a toast would be behind it
      mine.saved = added < questions.length ? `Saved ${added} of ${questions.length}: notes full` : "In your notes";
      mine.error = "";
      live.textContent = mine.saved;
      if (quiz === mine) render();
      foot.querySelector<HTMLElement>(".btn-primary")?.focus();
    } catch (error) {
      fail(errorMessage(error));
    } finally {
      saving = false;
    }
  }

  // ------------------------------------------------------------- opening
  function show() {
    render();
    dialog.showModal();
    if (quiz?.questions.length) focusQuestion();
    else foot.querySelector<HTMLElement>(".btn-primary")?.focus();
  }

  function reopen(mine: Quiz) {
    if (quiz !== mine || dialog.open) return;
    opener = null;
    show();
  }

  function open(course: Course, index: number) {
    const module = course.plan?.modules[index];
    if (!module || dialog.open) return;
    const account = app.account.state;
    // Course numbers repeat between accounts and the demo
    const key = JSON.stringify([app.store.kind, account.status === "signed-in" ? account.userId : "", course.id, module.title, module.due?.date]);
    const finished = quiz !== null && quiz.questions.length > 0 && quiz.at >= quiz.questions.length;
    if (quiz?.key !== key) {
      quiz = { key, courseId: course.id, index, title: module.title, topics: [], withNotes: false, questions: [], answers: [], at: 0, loading: false, error: "", asked: [], saved: "" };
    } else if (finished) {
      quiz.questions = [];
    }
    if (!quiz.loading) quiz.error = "";
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    subtitle.textContent = `${module.due ? `Review for ${module.due.title}` : module.title} · ${course.name}`;
    live.textContent = "";
    show();
    void coach.refreshUsage();
  }

  return { el: dialog, open };
}
