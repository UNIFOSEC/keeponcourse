import { todayISO } from "./dates";
import { courseModules, PLAN_LIMITS, type StudyPlan } from "./plan";
import type { Course } from "./types";

/**
 * Review quizzes: what to send Coach for a module or an exam, and what to
 * keep afterwards. The questions come from Coach (see coach/src/quiz.ts) and
 * are never stored; only the ones the learner chooses go into their notes.
 */

export interface QuizQuestion {
  question: string;
  options: string[];
  /** Index of the right option */
  answer: number;
  explanation: string;
  /** Index into the request's topics, or null when it isn't clear */
  topic: number | null;
}

export interface QuizRequest {
  course: string;
  description: string;
  exam?: { title: string; notes?: string };
  topics: { title: string; summary: string; notes?: string }[];
  avoid: string[];
}

/** Modules to quiz on: the module itself or, for an exam, the course up to that date. Empty when there's nothing to ask. */
export function quizModules(plan: StudyPlan, index: number, today = todayISO()): number[] {
  const module = plan.modules[index];
  if (!module) return [];
  const { due } = module;
  if (!due) return [index];
  // Deadlines are work to hand in, and an exam that's over needs no review
  if (due.kind !== "exam" || due.date < today) return [];
  const course = plan.modules.flatMap((m, i) => (m.due ? [] : [i]));
  const covered = course.filter((i) => plan.modules[i].done || plan.sessions.some((s) => s.module === i && s.date < due.date));
  return (covered.length ? covered : course).slice(0, PLAN_LIMITS.modules);
}

/** Whether there are notes to offer to send along. */
export const quizHasNotes = (plan: StudyPlan, index: number, modules: number[]) => [index, ...modules].some((i) => Boolean(plan.modules[i]?.notes));

/** Notes go along only when the learner says so, for this quiz. */
export function quizRequest(course: Course, plan: StudyPlan, index: number, modules: number[], withNotes: boolean, avoid: string[]): QuizRequest {
  const { due, notes } = plan.modules[index];
  return {
    course: course.name,
    description: course.description,
    ...(due && { exam: { title: due.title, ...(withNotes && notes && { notes }) } }),
    topics: modules.map((i) => {
      const m = plan.modules[i];
      return { title: m.title, summary: m.summary, ...(withNotes && m.notes && { notes: m.notes }) };
    }),
    avoid,
  };
}

/** Adds questions and their answers to a module's notes, as many as still fit. */
export function addToNotes(notes: string | undefined, heading: string, questions: QuizQuestion[]): { notes: string; added: number } {
  let text = notes?.trim() ?? "";
  let added = 0;
  for (const q of questions) {
    const entry = `${added ? "\n" : `${text ? "\n\n" : ""}${heading}\n`}Q: ${q.question}\nA: ${q.options[q.answer]}`;
    if (text.length + entry.length > PLAN_LIMITS.notes) continue;
    text += entry;
    added++;
  }
  return { notes: text, added };
}

/** "Scales, Songs and Chords" */
export function listNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** How many course modules an exam quiz leaves out because they come after it. */
export const modulesAfter = (plan: StudyPlan, modules: number[]) => courseModules(plan).length - modules.length;
