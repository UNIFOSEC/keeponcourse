import { addDays, daysUntil, todayISO } from "./dates";
import { isValidDate } from "./validation";

/**
 * Study plans: a course broken into modules (from a syllabus, via Coach) and
 * laid out as study sessions on the days and times the learner chooses.
 * Scheduling is deterministic and runs in the browser; the model only
 * suggests the modules and hour estimates.
 */

export interface PlanModule {
  title: string;
  summary: string;
  hours: number;
  done: boolean;
  /** What to study from: the lecture, the reading, the exercises */
  links?: ModuleLink[];
  /** The learner's own notes, plain text */
  notes?: string;
  /**
   * Set when this isn't course material but an exam or a deadline: its
   * sessions are the reviews (or the work) before that date. These come after
   * the course's own modules.
   */
  due?: DueDate;
}

export interface DueDate {
  kind: "exam" | "deadline";
  title: string;
  date: string; // YYYY-MM-DD
  time?: string; // "HH:MM"
}

export interface ModuleLink {
  url: string; // http(s) only, see normalizeUrl
  title?: string;
}

/** A check-in: the learner did the session, or chose to skip it. No status = not checked in yet. */
export type SessionStatus = "done" | "skipped";

export interface PlanSession {
  date: string; // YYYY-MM-DD
  minutes: number;
  module: number; // index into modules
  status?: SessionStatus;
  /** Minutes actually studied, when the session was done with the focus timer */
  actual_minutes?: number;
  /** "HH:MM" when the learner moved this session to a time of its own (see sessionTime) */
  time?: string;
}

/** Days with no study sessions, both ends included (a vacation, exam week...). */
export interface DaysOff {
  start: string; // YYYY-MM-DD
  end: string;
}

/** Start times for weekdays that differ from the plan's usual one, by weekday number ("0" = Sunday). */
export type DayTimes = Record<string, string>;

export interface StudyPlan {
  version: 1;
  days: number[]; // 0 = Sunday … 6 = Saturday
  session_minutes: number;
  start_time: string; // "HH:MM", local time
  day_times?: DayTimes;
  start_date: string; // YYYY-MM-DD
  days_off?: DaysOff[];
  modules: PlanModule[];
  sessions: PlanSession[];
}

export interface ScheduleOptions {
  startDate: string;
  days: number[];
  sessionMinutes: number;
  daysOff?: DaysOff[];
}

export const PLAN_LIMITS = { modules: 25, sessions: 400, hours: 60, daysOff: 20, daysOffLength: 366, due: 10, dueTitle: 60, dueSessions: 8, links: 5, url: 500, linkTitle: 80, notes: 2000 } as const;
export const SESSION_LENGTHS = [30, 45, 60, 90, 120] as const;
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const weekday = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** When a session starts: its own time if it was moved, else its weekday's time, else the plan's. */
export function sessionTime(plan: Pick<StudyPlan, "start_time" | "day_times">, session: Pick<PlanSession, "date" | "time">): string {
  return session.time ?? plan.day_times?.[weekday(session.date)] ?? plan.start_time;
}

const bySchedule = (plan: Pick<StudyPlan, "start_time" | "day_times">) => (a: PlanSession, b: PlanSession) =>
  a.date.localeCompare(b.date) || sessionTime(plan, a).localeCompare(sessionTime(plan, b)) || a.module - b.module;

/** Still to do: not checked in, and its module isn't finished. */
export const isOpen = (plan: Pick<StudyPlan, "modules">, s: PlanSession) => !s.status && !plan.modules[s.module]?.done;

export const isDayOff = (daysOff: DaysOff[] | undefined, date: string) => (daysOff ?? []).some((r) => date >= r.start && date <= r.end);

/** Lays modules out as sessions, in order, on the chosen weekdays, around the reviews before each exam or deadline. */
export function schedule(modules: (Pick<PlanModule, "hours"> & Partial<Pick<PlanModule, "due" | "done">>)[], options: ScheduleOptions): PlanSession[] {
  const counts = modules.map((m) => {
    const n = Math.ceil((m.hours * 60) / options.sessionMinutes);
    return m.due ? (m.done ? 0 : n) : Math.max(1, n);
  });
  return arrange(modules, counts, options);
}

/** Reviews first, on the last free days before their date; then everything else around them. */
function arrange(modules: Partial<Pick<PlanModule, "due">>[], counts: number[], options: ScheduleOptions, limit: number = PLAN_LIMITS.sessions, busy = new Set<string>()): PlanSession[] {
  const taken = new Set(busy);
  const wanted = modules.flatMap((m, module) => (m.due && counts[module] > 0 ? [{ module, due: m.due, count: counts[module] }] : []));
  const reviews = placeReviews(wanted, options, options.startDate, taken).slice(0, limit);
  const material = layOut(counts.map((n, i) => (modules[i].due ? 0 : n)), options, limit - reviews.length, taken);
  return [...material, ...reviews].sort((a, b) => a.date.localeCompare(b.date) || a.module - b.module);
}

/**
 * Picks days for review sessions: the last study days before the date, the
 * soonest exam first. Work on a deadline that's here or past starts as soon
 * as possible instead. May return fewer than asked when they don't all fit.
 * Adds the days it picks to `taken`.
 */
function placeReviews(wanted: { module: number; due: DueDate; count: number }[], { days, daysOff, sessionMinutes }: Pick<ScheduleOptions, "days" | "daysOff" | "sessionMinutes">, from: string, taken: Set<string>): PlanSession[] {
  const out: PlanSession[] = [];
  if (!days.length) return out;
  for (const { module, due, count } of [...wanted].sort((a, b) => a.due.date.localeCompare(b.due.date) || a.module - b.module)) {
    const late = due.kind === "deadline" && due.date <= from;
    const step = late ? 1 : -1;
    let left = Math.min(count, PLAN_LIMITS.sessions);
    for (let date = late ? from : addDays(due.date, -1); left > 0 && date >= from; date = addDays(date, step)) {
      if (!days.includes(weekday(date)) || isDayOff(daysOff, date) || taken.has(date)) continue;
      taken.add(date);
      out.push({ date, minutes: sessionMinutes, module });
      left--;
    }
  }
  return out;
}

/** Places counts[i] sessions of module i, modules in order, skipping busy dates and days off. */
function layOut(counts: number[], { startDate, days, sessionMinutes, daysOff }: ScheduleOptions, limit: number = PLAN_LIMITS.sessions, busy = new Set<string>()): PlanSession[] {
  const sessions: PlanSession[] = [];
  if (days.length === 0 || sessionMinutes <= 0) return sessions;
  let date = startDate;
  for (let index = 0; index < counts.length; index++) {
    let remaining = counts[index];
    while (remaining > 0 && sessions.length < limit) {
      if (days.includes(weekday(date)) && !busy.has(date) && !isDayOff(daysOff, date)) {
        sessions.push({ date, minutes: sessionMinutes, module: index });
        remaining--;
      }
      date = addDays(date, 1);
    }
  }
  return sessions;
}

/** The date of the last session still to do (skipped sessions don't count). */
export function finishDate(plan: Pick<StudyPlan, "sessions">): string | null {
  let last: string | null = null;
  for (const s of plan.sessions) if (s.status !== "skipped" && (last === null || s.date > last)) last = s.date;
  return last;
}

export function totalHours(modules: Pick<PlanModule, "hours">[]): number {
  return modules.reduce((sum, m) => sum + m.hours, 0);
}

/** The course's own modules, without exams and deadlines. */
export const courseModules = (plan: Pick<StudyPlan, "modules">) => plan.modules.filter((m) => !m.due);

export function progress(plan: StudyPlan): { done: number; total: number; pct: number } {
  const total = courseModules(plan).length;
  const done = courseModules(plan).filter((m) => m.done).length;
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}

/** The next session that's today or later, not checked in yet, and belongs to an unfinished module. */
export function nextSession(plan: StudyPlan, today = todayISO()): PlanSession | null {
  return plan.sessions.find((s) => s.date >= today && !s.status && !plan.modules[s.module]?.done) ?? null;
}

/** Sessions before today that were never checked in, for modules that aren't done: what "behind" means. */
export function missedSessions(plan: { sessions: PlanSession[]; modules: Pick<PlanModule, "done">[] }, today = todayISO()): PlanSession[] {
  return plan.sessions.filter((s) => s.date < today && !s.status && !plan.modules[s.module]?.done);
}

/** The Monday of the week containing a date (weeks run Monday to Sunday). */
export function weekStart(iso: string): string {
  return addDays(iso, -((weekday(iso) + 6) % 7));
}

/** Minutes a done session counts for: what the focus timer measured, or else its planned length. */
export const studiedMinutes = (s: PlanSession) => (s.status === "done" ? (s.actual_minutes ?? s.minutes) : 0);

/** This week's sessions across plans: how many are done (out of those not skipped), and minutes studied. */
export function weekProgress(plans: Pick<StudyPlan, "sessions">[], today = todayISO()): { done: number; total: number; minutes: number } {
  const start = weekStart(today);
  const end = addDays(start, 6);
  let done = 0;
  let total = 0;
  let minutes = 0;
  for (const plan of plans) {
    for (const s of plan.sessions) {
      if (s.date < start || s.date > end || s.status === "skipped") continue;
      total++;
      if (s.status === "done") {
        done++;
        minutes += studiedMinutes(s);
      }
    }
  }
  return { done, total, minutes };
}

/** "2h 45m", "50m" */
export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = Math.round(total % 60);
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

/**
 * Weeks in a row with at least one study session done, counting back from
 * last week. This week adds to the streak once a session is done, but an
 * unfinished week in progress doesn't break it.
 */
export function studyStreak(plans: Pick<StudyPlan, "sessions">[], today = todayISO()): number {
  const weeks = new Set<string>();
  for (const plan of plans) for (const s of plan.sessions) if (s.status === "done" && s.date <= today) weeks.add(weekStart(s.date));
  let week = weekStart(today);
  let streak = weeks.has(week) ? 1 : 0;
  week = addDays(week, -7);
  while (weeks.has(week)) {
    streak++;
    week = addDays(week, -7);
  }
  return streak;
}

/** Done sessions out of all sessions that aren't skipped. */
export function sessionProgress(plan: Pick<StudyPlan, "sessions">): { done: number; total: number } {
  const counted = plan.sessions.filter((s) => s.status !== "skipped");
  return { done: counted.filter((s) => s.status === "done").length, total: counted.length };
}

/**
 * Checks a session in (done or skipped) or clears its check-in. Marking the
 * last open session of a module done also marks the module done (not for a
 * deadline: the learner ticks that when it's handed in).
 */
export function setSessionStatus(
  plan: StudyPlan,
  index: number,
  status: SessionStatus | null,
  actualMinutes?: number,
): { plan: StudyPlan; finishedModule: number | null } {
  const target = plan.sessions[index];
  if (!target) return { plan, finishedModule: null };
  const sessions: PlanSession[] = plan.sessions.map((s, i) => {
    if (i !== index) return s;
    const { status: _old, actual_minutes: _minutes, ...rest } = s;
    if (!status) return rest;
    const measured = status === "done" && actualMinutes !== undefined ? Math.min(600, Math.max(1, Math.round(actualMinutes))) : undefined;
    return { ...rest, status, ...(measured !== undefined ? { actual_minutes: measured } : {}) };
  });
  let finishedModule: number | null = null;
  let modules = plan.modules;
  const module = plan.modules[target.module];
  if (status === "done" && module && !module.done && module.due?.kind !== "deadline") {
    const open = sessions.some((s) => s.module === target.module && s.status !== "done" && s.status !== "skipped");
    if (!open) {
      finishedModule = target.module;
      modules = plan.modules.map((m, i) => (i === target.module ? { ...m, done: true } : m));
    }
  }
  return { plan: { ...plan, sessions, modules }, finishedModule };
}

// ------------------------------------------------------- moving one session

/**
 * Moves one open session to another date and time; the rest of the plan stays
 * as it is. A time that's the usual one for that day isn't stored, so the
 * session keeps following the plan.
 */
export function moveSession(plan: StudyPlan, index: number, date: string, time: string): StudyPlan {
  const target = plan.sessions[index];
  if (!target || !isOpen(plan, target) || !isValidDate(date) || !TIME.test(time)) return plan;
  const { time: _old, ...rest } = target;
  const moved: PlanSession = { ...rest, date };
  if (sessionTime(plan, moved) !== time) moved.time = time;
  return { ...plan, sessions: plan.sessions.map((s, i) => (i === index ? moved : s)).sort(bySchedule(plan)) };
}

// ------------------------------------------------------------------ time off

/** Sorted, with overlapping ranges merged. */
export function mergeDaysOff(ranges: DaysOff[]): DaysOff[] {
  const out: DaysOff[] = [];
  for (const r of [...ranges].sort((a, b) => a.start.localeCompare(b.start))) {
    const last = out.at(-1);
    if (last && r.start <= last.end) last.end = r.end > last.end ? r.end : last.end;
    else out.push({ start: r.start, end: r.end });
  }
  return out;
}

/** Time off is shared by every plan: all ranges that aren't over yet. */
export function sharedDaysOff(plans: Pick<StudyPlan, "days_off">[], today = todayISO()): DaysOff[] {
  return mergeDaysOff(plans.flatMap((p) => p.days_off ?? []).filter((r) => r.end >= today));
}

const withDaysOff = (plan: StudyPlan, daysOff: DaysOff[], sessions: PlanSession[]): StudyPlan => {
  const { days_off: _old, ...rest } = plan;
  return { ...rest, ...(daysOff.length ? { days_off: daysOff } : {}), sessions };
};

/** The first study day on or after `from` that isn't off or taken. */
function nextStudyDay(plan: StudyPlan, from: string, daysOff: DaysOff[], taken: Set<string>): string {
  let date = from;
  while (!plan.days.includes(weekday(date)) || isDayOff(daysOff, date) || taken.has(date)) date = addDays(date, 1);
  return date;
}

/** The learner gave this session a time of its own, or a day outside the plan's. */
export const movedByHand = (plan: Pick<StudyPlan, "days">, s: PlanSession) => s.time !== undefined || !plan.days.includes(weekday(s.date));

/** Splits the sessions time off can move (open, from `from` on) from those that stay. */
function movable(plan: StudyPlan, from: string): { open: PlanSession[]; rest: PlanSession[]; taken: Set<string> } {
  const open = plan.sessions.filter((s) => isOpen(plan, s) && s.date >= from).sort(bySchedule(plan));
  const rest = plan.sessions.filter((s) => !open.includes(s));
  return { open, rest, taken: new Set(rest.filter((s) => s.date >= from && s.status).map((s) => s.date)) };
}

/**
 * Adds days off: sessions that fall in them move to the next free study days,
 * in order, and push later ones along only as far as needed. Sessions the
 * learner moved by hand hold their place unless they're in the days off.
 * Reviews before an exam move to the last free days before it instead.
 * `daysOff` is the complete list, with `added` in it. Sessions already missed
 * stay missed.
 */
export function addDaysOff(plan: StudyPlan, daysOff: DaysOff[], added: DaysOff, today = todayISO()): StudyPlan {
  const counts = new Map<number, number>();
  const upcoming = (s: PlanSession) => Boolean(plan.modules[s.module]?.due) && isOpen(plan, s) && s.date >= today;
  const hit = new Set(plan.sessions.filter((s) => upcoming(s) && isDayOff([added], s.date)).map((s) => s.module));
  const sessions = plan.sessions.filter((s) => {
    if (!upcoming(s) || !hit.has(s.module)) return true;
    counts.set(s.module, (counts.get(s.module) ?? 0) + 1);
    return false;
  });
  return makeRoom({ ...plan, sessions }, daysOff, (date) => isDayOff([added], date), counts, today);
}

/**
 * Places review sessions (`reviews`: how many for each module), and moves the
 * course's own sessions off those days and off `blocked` ones: to the next
 * free study days, in order, pushing later ones along only as far as needed.
 */
function makeRoom(plan: StudyPlan, daysOff: DaysOff[], blocked: (date: string) => boolean, reviews: Map<number, number>, today: string): StudyPlan {
  const { open, rest, taken } = movable(plan, today);
  const fixed = (s: PlanSession) => Boolean(plan.modules[s.module]?.due) || (movedByHand(plan, s) && !blocked(s.date));
  for (const s of open) if (fixed(s)) taken.add(s.date);
  const placed = placeReviews(
    [...reviews].flatMap(([module, count]) => (plan.modules[module]?.due ? [{ module, due: plan.modules[module].due!, count }] : [])),
    { days: plan.days, daysOff, sessionMinutes: plan.session_minutes },
    plan.start_date > today ? plan.start_date : today,
    taken,
  );
  const reserved = new Set(placed.map((s) => s.date));
  let pushing = false;
  let previous = "";
  const sessions = open.map((s) => {
    if (fixed(s)) return s;
    const hit = blocked(s.date) || reserved.has(s.date);
    if (!hit && (!pushing || s.date > previous)) {
      pushing = false;
      return s;
    }
    pushing = true;
    const after = previous ? addDays(previous, 1) : s.date;
    previous = nextStudyDay(plan, after > s.date ? after : s.date, daysOff, taken);
    const { time: _time, ...moved } = s;
    return { ...moved, date: previous };
  });
  return withDaysOff(plan, daysOff, [...rest, ...sessions, ...placed].sort(bySchedule(plan)));
}

/**
 * Removes days off: later sessions move back up to fill the freed study days,
 * in order. Sessions the learner moved by hand, and reviews, stay put.
 * `daysOff` is the list without `removed`.
 */
export function removeDaysOff(plan: StudyPlan, daysOff: DaysOff[], removed: DaysOff, today = todayISO()): StudyPlan {
  return pullUp(plan, daysOff, [today, removed.start, plan.start_date].sort().at(-1)!);
}

/** Moves the course's own sessions up into free study days, from a date on. */
function pullUp(plan: StudyPlan, daysOff: DaysOff[], from: string): StudyPlan {
  const { open, rest, taken } = movable(plan, from);
  const stays = (s: PlanSession) => Boolean(plan.modules[s.module]?.due) || movedByHand(plan, s);
  for (const s of open) if (stays(s)) taken.add(s.date);
  let next = from;
  const sessions = open.map((s) => {
    if (stays(s)) return s;
    const date = nextStudyDay(plan, next, daysOff, taken);
    const earlier = date < s.date ? date : s.date;
    next = addDays(earlier, 1);
    return { ...s, date: earlier };
  });
  return withDaysOff(plan, daysOff, [...rest, ...sessions].sort(bySchedule(plan)));
}

// ------------------------------------------------------- exams and deadlines

/** What the sessions before it are called, in the plan, reminders and calendars. */
export const reviewTitle = (due: Pick<DueDate, "kind" | "title">) => `${due.kind === "exam" ? "Review for" : "Work on"} ${due.title}`.slice(0, 80);

export interface DueItem {
  index: number; // into plan.modules
  module: PlanModule;
  due: DueDate;
}

/** A plan's exams and deadlines, soonest first. */
export function dueItems(plan: Pick<StudyPlan, "modules">): DueItem[] {
  return plan.modules
    .flatMap((module, index) => (module.due ? [{ index, module, due: module.due }] : []))
    .sort((a, b) => a.due.date.localeCompare(b.due.date) || (a.due.time ?? "").localeCompare(b.due.time ?? ""));
}

/** Still ahead: an exam that hasn't been, or a deadline not ticked off (even if it's late). */
export const isDueAhead = ({ due, module }: DueItem, today = todayISO()) => (due.kind === "exam" ? due.date >= today : !module.done);

const isReview = (index: number, today: string) => (s: PlanSession) => s.module === index && !s.status && s.date >= today;

/**
 * Adds an exam or deadline (`index` null) or changes one, with `count`
 * sessions before it. The course's own sessions on those days move later;
 * days it no longer needs are filled again.
 */
export function setDue(plan: StudyPlan, index: number | null, due: DueDate, count: number, today = todayISO()): StudyPlan {
  const daysOff = plan.days_off ?? [];
  const before = index === null ? null : plan.modules[index];
  const at = index ?? plan.modules.length;
  const cleared = index === null ? plan : clearReviews(plan, index, today);
  const alreadyDone = plan.sessions.filter((s) => s.module === at && s.status === "done").length;
  // A deadline that's handed in stays so, whatever else changes
  const handedIn = due.kind === "deadline" && before?.done === true;
  const left = handedIn ? 0 : Math.max(0, count - alreadyDone);
  const { due: _due, ...rest } = before ?? { summary: "" };
  const module: PlanModule = { ...rest, title: reviewTitle(due), hours: (count * plan.session_minutes) / 60, done: left === 0 ? (before?.done ?? false) : false, due };
  const modules = index === null ? [...plan.modules, module] : plan.modules.map((m, i) => (i === index ? module : m));
  return makeRoom({ ...cleared, modules }, daysOff, () => false, new Map([[at, left]]), today);
}

/** Takes out the open sessions before an exam, and fills the days they leave. */
function clearReviews(plan: StudyPlan, index: number, today: string): StudyPlan {
  const mine = isReview(index, today);
  const first = plan.sessions.find(mine)?.date;
  if (!first) return plan;
  return pullUp({ ...plan, sessions: plan.sessions.filter((s) => !mine(s)) }, plan.days_off ?? [], first);
}

/** Removes an exam or deadline. When the learner already studied for it, that stays on record as a finished module. */
export function removeDue(plan: StudyPlan, index: number, today = todayISO()): StudyPlan {
  if (!plan.modules[index]?.due) return plan;
  const cleared = clearReviews(plan, index, today);
  if (cleared.sessions.some((s) => s.module === index && s.status === "done")) {
    return { ...cleared, modules: cleared.modules.map((m, i) => {
      if (i !== index) return m;
      const { due: _due, ...rest } = m;
      return { ...rest, done: true };
    }) };
  }
  return {
    ...cleared,
    modules: cleared.modules.filter((_, i) => i !== index),
    sessions: cleared.sessions.filter((s) => s.module !== index).map((s) => (s.module > index ? { ...s, module: s.module - 1 } : s)),
  };
}

/** What a change does, for the preview: when the reviews are, how many other sessions move, and how many come after the exam. */
export function dueEffect(before: StudyPlan, after: StudyPlan, index: number, today = todayISO()): { reviews: string[]; moved: number; late: number; newlyLate: number } {
  const date = after.modules[index].due!.date;
  const own = (p: StudyPlan) => p.sessions.filter((s) => isOpen(p, s) && s.date >= today && !p.modules[s.module]?.due);
  const was = own(before);
  const now = own(after);
  const late = now.filter((s) => s.date > date).length;
  return {
    reviews: after.sessions.filter(isReview(index, today)).map((s) => s.date),
    moved: now.filter((s, i) => s.date !== was[i]?.date).length,
    late,
    newlyLate: Math.max(0, late - was.filter((s) => s.date > date).length),
  };
}

/** "Module 2 of 5", or what its exam or deadline is and when. */
export function moduleLabel(plan: Pick<StudyPlan, "modules">, index: number, formatDay: (iso: string) => string): string {
  const due = plan.modules[index]?.due;
  if (due) return `${due.kind === "exam" ? "Exam" : "Due"} ${formatDay(due.date)}`;
  return `Module ${plan.modules.slice(0, index + 1).filter((m) => !m.due).length} of ${courseModules(plan).length}`;
}

// ------------------------------------------------------------- rescheduling

/** The start times to store: only for study days, and only where they differ from the usual time. */
export function tidyDayTimes(dayTimes: DayTimes | undefined, days: number[], startTime: string): DayTimes | undefined {
  const entries = Object.entries(dayTimes ?? {}).filter(([day, time]) => days.includes(Number(day)) && TIME.test(time) && time !== startTime);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** Changes when sessions start, without moving them to other days. */
export function retime(plan: StudyPlan, startTime: string, dayTimes?: DayTimes): StudyPlan {
  const { day_times: _old, ...rest } = plan;
  const tidy = tidyDayTimes(dayTimes, plan.days, startTime);
  // Sessions already checked in keep the time they had
  const sessions = plan.sessions.map((s) => {
    if (!s.status || s.time) return s;
    const was = sessionTime(plan, s);
    return was === sessionTime({ start_time: startTime, day_times: tidy }, s) ? s : { ...s, time: was };
  });
  const next: StudyPlan = { ...rest, start_time: startTime, ...(tidy ? { day_times: tidy } : {}), sessions };
  return { ...next, sessions: [...sessions].sort(bySchedule(next)) };
}

export interface CatchUpOptions {
  today?: string;
  days?: number[];
  sessionMinutes?: number;
}

/**
 * Reschedules the work that's left so the plan starts again from today.
 * Done sessions stay where they are; past sessions that were never checked in
 * stay on record as skipped. Each unfinished module gets the time it still
 * needs (its hours minus the time already done), in the new session length,
 * on the chosen days, from today on (or from the plan's start, if it hasn't
 * started yet), around any days off. Reviews go right before their exam.
 */
export function catchUp(plan: StudyPlan, { today = todayISO(), days = plan.days, sessionMinutes = plan.session_minutes }: CatchUpOptions = {}): StudyPlan {
  const kept: PlanSession[] = [];
  for (const s of plan.sessions) {
    if (s.status === "done") kept.push(s);
    else if (s.date < today) kept.push(s.status ? s : { ...s, status: "skipped" });
  }
  const doneMinutes = new Map<number, number>();
  for (const s of kept) if (s.status === "done") doneMinutes.set(s.module, (doneMinutes.get(s.module) ?? 0) + s.minutes);

  const counts = plan.modules.map((m, i) => {
    if (m.done) return 0;
    const left = m.hours * 60 - (doneMinutes.get(i) ?? 0);
    return left > 0 ? Math.ceil(left / sessionMinutes) : 0;
  });
  const busy = new Set(kept.filter((s) => s.date >= today).map((s) => s.date));
  const fresh = arrange(plan.modules, counts, { startDate: plan.start_date > today ? plan.start_date : today, days, sessionMinutes, daysOff: plan.days_off }, Math.max(0, PLAN_LIMITS.sessions - kept.length), busy);
  const { day_times: dayTimes, ...rest } = plan;
  const tidy = tidyDayTimes(dayTimes, days, plan.start_time);
  const next: StudyPlan = { ...rest, ...(tidy ? { day_times: tidy } : {}), days: [...days].sort(), session_minutes: sessionMinutes, sessions: [] };
  return { ...next, sessions: [...kept, ...fresh].sort(bySchedule(next)) };
}

/** Days the plan finishes before (+) or after (−) the target date. */
export function slackDays(plan: Pick<StudyPlan, "sessions">, targetDate: string): number | null {
  const end = finishDate(plan);
  return end ? daysUntil(targetDate, end) : null;
}

// --------------------------------------------------------- links and notes

/** A web address as typed ("example.com/lesson" is fine), or null. Only http(s): nothing that could run code. */
export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  // Another scheme (mailto:, javascript:, file:), but not a port ("localhost:8000")
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) && !/^https?:\/\//i.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
    return url.href.length <= PLAN_LIMITS.url ? url.href : null;
  } catch {
    return null;
  }
}

/** The link's name, or its site when it has none. */
export const linkLabel = (link: ModuleLink) => link.title || new URL(link.url).hostname.replace(/^www\./, "");

export const hasMaterials = (m: Pick<PlanModule, "links" | "notes">) => Boolean(m.links?.length || m.notes);

/** Sets one module's links and notes; empty ones aren't stored. */
export function setMaterials(plan: StudyPlan, index: number, links: ModuleLink[], notes: string): StudyPlan {
  const text = notes.trim();
  return {
    ...plan,
    modules: plan.modules.map((m, i) => {
      if (i !== index) return m;
      const { links: _links, notes: _notes, ...rest } = m;
      return { ...rest, ...(links.length ? { links } : {}), ...(text ? { notes: text } : {}) };
    }),
  };
}

/**
 * The database holds plans up to 64 KB. Counts each session at its largest
 * (checked in, timed and moved) and leaves room for a catch-up to add more,
 * so long notes can never stop a check-in from saving.
 */
export function materialsFit(plan: StudyPlan): boolean {
  const sessions = Math.min(PLAN_LIMITS.sessions, Math.ceil(plan.sessions.length * 1.25));
  const modules = new TextEncoder().encode(JSON.stringify(plan.modules)).length;
  return modules + plan.modules.length * 40 + sessions * 120 + 3000 <= 65_536;
}

/** Rebuilding a plan: modules that keep their title keep their links and notes. */
export function keepMaterials<T extends PlanModule>(modules: T[], before: PlanModule[]): T[] {
  const left = before.filter(hasMaterials);
  return modules.map((m) => {
    if (hasMaterials(m)) return m;
    const i = left.findIndex((b) => b.title.trim().toLowerCase() === m.title.trim().toLowerCase());
    if (i < 0) return m;
    const [{ links, notes }] = left.splice(i, 1);
    return { ...m, ...(links ? { links } : {}), ...(notes ? { notes } : {}) };
  });
}

/** Modules whose links and notes a rebuilt plan would drop. */
export const lostMaterials = (modules: PlanModule[], before: PlanModule[]) =>
  before.filter((b) => hasMaterials(b) && !modules.some((m) => m.links === b.links && m.notes === b.notes));

function sanitizeDue(value: unknown): DueDate | undefined {
  if (!isObject(value) || (value.kind !== "exam" && value.kind !== "deadline") || !isValidDate(value.date) || typeof value.title !== "string") return undefined;
  const title = value.title.trim().slice(0, PLAN_LIMITS.dueTitle);
  if (!title) return undefined;
  return { kind: value.kind, title, date: value.date as string, ...(typeof value.time === "string" && TIME.test(value.time) ? { time: value.time } : {}) };
}

function sanitizeLinks(value: unknown): ModuleLink[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isObject)
    .slice(0, PLAN_LIMITS.links)
    .flatMap((l) => {
      const url = typeof l.url === "string" ? normalizeUrl(l.url) : null;
      const title = typeof l.title === "string" ? l.title.trim().slice(0, PLAN_LIMITS.linkTitle) : "";
      return url ? [title ? { url, title } : { url }] : [];
    });
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Checks a plan read from storage, the API or the database, which are all
 * user-controllable. Returns a clean copy, or null if it isn't a valid plan.
 */
export function sanitizePlan(value: unknown): StudyPlan | null {
  if (!isObject(value) || value.version !== 1) return null;
  const days = Array.isArray(value.days) ? [...new Set(value.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
  const minutes = Number(value.session_minutes);
  if (!days.length || !Number.isInteger(minutes) || minutes < 15 || minutes > 240) return null;
  if (typeof value.start_time !== "string" || !TIME.test(value.start_time)) return null;
  if (!isValidDate(value.start_date)) return null;
  if (!Array.isArray(value.modules) || !Array.isArray(value.sessions)) return null;

  const modules: PlanModule[] = value.modules
    .filter(isObject)
    .slice(0, PLAN_LIMITS.modules + PLAN_LIMITS.due)
    .map((m) => {
      const due = sanitizeDue(m.due);
      const links = sanitizeLinks(m.links);
      const notes = typeof m.notes === "string" ? m.notes.trim().slice(0, PLAN_LIMITS.notes) : "";
      return {
        title: String(m.title ?? "").slice(0, 80),
        summary: String(m.summary ?? "").slice(0, 200),
        // An exam can have no review sessions
        hours: due ? Math.min(PLAN_LIMITS.hours, Math.max(0, Number(m.hours) || 0)) : Math.min(PLAN_LIMITS.hours, Math.max(0.25, Number(m.hours) || 1)),
        // Once an exam has been, there's nothing left to review for it
        done: m.done === true || (due?.kind === "exam" && due.date < todayISO()),
        ...(links.length ? { links } : {}),
        ...(notes ? { notes } : {}),
        ...(due ? { due } : {}),
      };
    })
    .filter((m) => m.title.trim());
  if (!modules.length) return null;

  const sessions: PlanSession[] = value.sessions
    .filter(isObject)
    .slice(0, PLAN_LIMITS.sessions)
    .filter((s) => isValidDate(s.date) && Number.isInteger(s.module) && (s.module as number) >= 0 && (s.module as number) < modules.length)
    .map((s) => {
      // Sessions keep their own length (it can differ after a catch-up changed the session length)
      const own = Number(s.minutes);
      const session: PlanSession = { date: s.date as string, minutes: Number.isInteger(own) && own >= 15 && own <= 240 ? own : minutes, module: s.module as number };
      if (s.status === "done" || s.status === "skipped") session.status = s.status;
      const actual = Number(s.actual_minutes);
      if (session.status === "done" && Number.isInteger(actual) && actual >= 1 && actual <= 600) session.actual_minutes = actual;
      if (typeof s.time === "string" && TIME.test(s.time)) session.time = s.time;
      return session;
    });

  const dayTimes = isObject(value.day_times)
    ? tidyDayTimes(Object.fromEntries(Object.entries(value.day_times).filter((e): e is [string, string] => /^[0-6]$/.test(e[0]) && typeof e[1] === "string")), days, value.start_time)
    : undefined;
  const daysOff = Array.isArray(value.days_off)
    ? mergeDaysOff(
        value.days_off
          .filter(isObject)
          .slice(0, PLAN_LIMITS.daysOff)
          .filter((r) => isValidDate(r.start) && isValidDate(r.end) && r.start <= r.end && daysUntil(r.end, r.start) < PLAN_LIMITS.daysOffLength)
          .map((r) => ({ start: r.start as string, end: r.end as string })),
      )
    : [];

  return {
    version: 1,
    days,
    session_minutes: minutes,
    start_time: value.start_time,
    ...(dayTimes ? { day_times: dayTimes } : {}),
    start_date: value.start_date,
    ...(daysOff.length ? { days_off: daysOff } : {}),
    modules,
    sessions,
  };
}

export function defaultStartDate(): string {
  return addDays(todayISO(), 1);
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const fromMinutes = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;

export interface OtherPlan {
  name: string;
  plan: StudyPlan;
}

/** How many of these sessions overlap sessions from other plans at the same time. `startTime` is one time, or each session's. */
export function countConflicts(sessions: PlanSession[], startTime: string | ((s: PlanSession) => string), others: OtherPlan[]): { count: number; names: string[] } {
  const names = new Set<string>();
  let count = 0;
  for (const session of sessions) {
    const start = toMinutes(typeof startTime === "string" ? startTime : startTime(session));
    const end = start + session.minutes;
    const clash = others.find(({ plan }) =>
      plan.sessions.some((s) => {
        if (s.date !== session.date || !isOpen(plan, s)) return false;
        const otherStart = toMinutes(sessionTime(plan, s));
        return otherStart < end && start < otherStart + s.minutes;
      }),
    );
    if (clash) {
      count++;
      names.add(clash.name);
    }
  }
  return { count, names: [...names] };
}

/**
 * Start times with no clashes, by weekday: one for every day when they all
 * start at the same time, else only for the days that clash. Null when a day
 * has no free time.
 */
export function suggestTimes(sessions: PlanSession[], timeOf: (s: PlanSession) => string, others: OtherPlan[]): DayTimes | null {
  const byDay = new Map<string, PlanSession[]>();
  for (const s of sessions) byDay.set(String(weekday(s.date)), [...(byDay.get(String(weekday(s.date))) ?? []), s]);
  if (new Set(sessions.map(timeOf)).size === 1) {
    const free = suggestFreeTime(sessions, timeOf(sessions[0]), others);
    if (free) return Object.fromEntries([...byDay.keys()].map((day) => [day, free]));
  }
  const out: DayTimes = {};
  for (const [day, list] of byDay) {
    if (!countConflicts(list, timeOf, others).count) continue;
    const free = suggestFreeTime(list, timeOf(list[0]), others);
    if (!free) return null;
    out[day] = free;
  }
  return Object.keys(out).length ? out : null;
}

/** The earliest start time (30-minute steps, from 6 AM to 10 PM) with no clashes. */
export function suggestFreeTime(sessions: PlanSession[], preferred: string, others: OtherPlan[]): string | null {
  const preferredMinutes = toMinutes(preferred);
  const candidates: number[] = [];
  for (let t = 6 * 60; t <= 22 * 60; t += 30) candidates.push(t);
  // Prefer times closest to what the learner picked
  candidates.sort((a, b) => Math.abs(a - preferredMinutes) - Math.abs(b - preferredMinutes) || a - b);
  for (const t of candidates) {
    const time = fromMinutes(t);
    if (countConflicts(sessions, time, others).count === 0) return time;
  }
  return null;
}
