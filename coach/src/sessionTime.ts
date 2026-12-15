/**
 * When a study session starts, as "HH:MM" in the learner's time zone: its own
 * time if it was moved, else its weekday's time, else the plan's usual one.
 * Same rule as sessionTime() in web/src/plan.ts, but the plan is user data
 * straight from the database, so anything malformed is ignored.
 */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const valid = (value: unknown): value is string => typeof value === "string" && TIME.test(value);

export function sessionTime(plan: { start_time?: unknown; day_times?: unknown }, session: { date: string; time?: unknown }): string {
  if (valid(session.time)) return session.time;
  const [y, m, d] = session.date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const own = typeof plan.day_times === "object" && plan.day_times !== null ? (plan.day_times as Record<string, unknown>)[String(weekday)] : undefined;
  if (valid(own)) return own;
  return valid(plan.start_time) ? plan.start_time : "19:00";
}
