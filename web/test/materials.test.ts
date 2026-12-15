// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../src/app";
import { catchUp, keepMaterials, linkLabel, lostMaterials, materialsFit, normalizeUrl, PLAN_LIMITS, sanitizePlan, schedule, setMaterials, setSessionStatus, type PlanModule, type StudyPlan } from "../src/plan";
import type { Course } from "../src/types";
import { createMaterialsDialog, materialChips } from "../src/ui/materials";

const mod = (title: string, extra: Partial<PlanModule> = {}): PlanModule => ({ title, summary: "", hours: 2, done: false, ...extra });
function plan(modules = [mod("One"), mod("Two")]): StudyPlan {
  const opts = { startDate: "2026-11-02", days: [1, 3, 5], sessionMinutes: 60 };
  return { version: 1, days: opts.days, session_minutes: 60, start_time: "19:00", start_date: opts.startDate, modules, sessions: schedule(modules, opts) };
}
const roundTrip = (p: unknown) => sanitizePlan(JSON.parse(JSON.stringify(p)));

describe("links", () => {
  it.each([
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
    ["  example.com/lesson ", "https://example.com/lesson"],
    ["http://localhost:8000/x", "http://localhost:8000/x"],
    ["localhost:8000/x", "https://localhost:8000/x"],
    ["HTTPS://Example.com", "https://example.com/"],
  ])("accepts %s", (input, url) => expect(normalizeUrl(input)).toBe(url));

  it.each(["", "javascript:alert(1)", " JavaScript:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "mailto:a@b.co", "file:///c:/x", "notes", "two words.com", "https://", `https://a.co/${"x".repeat(500)}`])(
    "refuses %j",
    (input) => expect(normalizeUrl(input)).toBeNull(),
  );

  it("are named by their site when they have no name", () => {
    expect(linkLabel({ url: "https://www.example.com/a" })).toBe("example.com");
    expect(linkLabel({ url: "https://www.example.com/a", title: "Lecture 3" })).toBe("Lecture 3");
  });
});

describe("links and notes in a plan", () => {
  it("are saved, read back and cleared, and stay through check-ins and catch-ups", () => {
    const p = setMaterials(plan(), 0, [{ url: "https://a.co/", title: "A" }], "  Line 1\nLine 2  ");
    expect(p.modules[0]).toMatchObject({ links: [{ url: "https://a.co/", title: "A" }], notes: "Line 1\nLine 2" });
    expect(p.modules[1]).toEqual(mod("Two"));
    expect(roundTrip(p)).toEqual(p);
    expect(setSessionStatus(p, 0, "done").plan.modules[0].notes).toBe("Line 1\nLine 2");
    expect(catchUp(p, { today: "2026-12-01", days: [1], sessionMinutes: 60 }).modules[0].links).toHaveLength(1);
    expect(setMaterials(p, 0, [], " ")).toEqual(plan());
  });

  it("drops unsafe or malformed ones read from storage", () => {
    const raw = { ...plan(), modules: [{ ...mod("One"), links: [{ url: "javascript:alert(1)" }, "x", null, { url: 5 }, { url: "https://ok.co/", title: 7 }], notes: { a: 1 } }, { ...mod("Two"), links: "no", notes: "x".repeat(9000) }] };
    const clean = roundTrip(raw)!;
    expect(clean.modules[0]).toEqual({ ...mod("One"), links: [{ url: "https://ok.co/" }] });
    expect(clean.modules[1].links).toBeUndefined();
    expect(clean.modules[1].notes).toHaveLength(PLAN_LIMITS.notes);
  });

  it("always leave room for every check-in within the database's 64 KB", () => {
    expect(materialsFit(setMaterials(plan(), 0, [], "x".repeat(2000)))).toBe(true);
    // Grow notes one module at a time (3 bytes a character) until the editor would refuse
    let p = plan(Array.from({ length: 25 }, (_, i) => mod(`Module ${i}`, { hours: 4, summary: "s".repeat(200) })));
    let refused = false;
    for (let i = 0; i < 25; i++) {
      const next = setMaterials(p, i, [], "あ".repeat(2000));
      if (!materialsFit(next)) {
        refused = true;
        break;
      }
      p = next;
    }
    expect(refused).toBe(true);
    const worst = { ...p, sessions: p.sessions.map((s) => ({ ...s, status: "skipped", actual_minutes: 600, time: "08:30" })) };
    // The database writes a space after every colon and comma
    const stored = JSON.stringify(worst).replace(/([:,])(?=["\d[{tf])/g, "$1 ");
    expect(new TextEncoder().encode(stored).length).toBeLessThan(65_536);
  });

  it("follow modules with the same title into a rebuilt plan, and the rest are reported", () => {
    const before = [mod("Intro", { notes: "a" }), mod("Verbs", { links: [{ url: "https://v.co/" }] }), mod("Plain")];
    const after = keepMaterials([mod(" intro "), mod("Nouns"), mod("Plain")], before);
    expect(after[0].notes).toBe("a");
    expect(after[1]).toEqual(mod("Nouns"));
    expect(lostMaterials(after, before).map((m) => m.title)).toEqual(["Verbs"]);
    expect(lostMaterials(before.map((m) => ({ ...m, title: "Renamed" })), before)).toEqual([]);
  });
});

describe("the links and notes dialog", () => {
  let course: Course;
  let update: ReturnType<typeof vi.fn>;
  let d: ReturnType<typeof createMaterialsDialog>;
  const q = <T extends HTMLElement>(s: string) => d.el.querySelector<T>(s)!;
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event("input"));
  };
  const submit = async () => {
    q("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r));
  };
  const cancel = () => q<HTMLButtonElement>(".modal-foot .btn-ghost");

  beforeEach(() => {
    course = { id: 1, name: "Piano", description: "d", target_date: "2026-12-01", status: "In Progress", created_at: "", plan: plan() };
    update = vi.fn(async (_id: number, patch: { plan: StudyPlan }) => Object.assign(course, patch));
    d = createMaterialsDialog({ get courses() { return [course]; }, update } as unknown as App);
    document.body.replaceChildren(d.el);
  });

  it("saves links and notes on the plan as it is now, not as it was when the dialog opened", async () => {
    d.open(course, 1);
    type(q("[aria-label='Link 1 address']"), "example.com/lesson");
    type(q("[aria-label='Link 1 name']"), "Lecture");
    type(q<HTMLTextAreaElement>("textarea"), "Bars 1-8");
    course.plan = setSessionStatus(course.plan!, 0, "done").plan; // checked in meanwhile
    await submit();
    expect(course.plan.modules[1]).toMatchObject({ links: [{ url: "https://example.com/lesson", title: "Lecture" }], notes: "Bars 1-8" });
    expect(course.plan.sessions[0].status).toBe("done");
    expect(d.el.open).toBe(false);
  });

  it("explains a bad link and keeps everything typed", async () => {
    d.open(course, 0);
    type(q("[aria-label='Link 1 address']"), "javascript:alert(1)");
    await submit();
    expect(update).not.toHaveBeenCalled();
    expect(q("[role=alert]").textContent).toContain("doesn't look right");
    expect(d.el.open).toBe(true);
  });

  it("asks before throwing away changes, and not when there are none", () => {
    d.open(course, 0);
    cancel().click();
    expect(d.el.open).toBe(false);
    d.open(course, 0);
    type(q<HTMLTextAreaElement>("textarea"), "New");
    cancel().click();
    expect(d.el.open).toBe(true);
    expect(cancel().textContent).toBe("Discard changes");
    cancel().click();
    expect(d.el.open).toBe(false);
    d.open(course, 0);
    expect(q<HTMLTextAreaElement>("textarea").value).toBe("");
  });

  it("keeps the notes on screen when saving fails or the module is gone", async () => {
    d.open(course, 0);
    type(q<HTMLTextAreaElement>("textarea"), "Keep me");
    update.mockRejectedValueOnce(new Error("Offline"));
    await submit();
    expect(q("[role=alert]").textContent).toBe("Offline");
    course.plan = null;
    await submit();
    expect(q("[role=alert]").textContent).toContain("Copy your notes");
    expect(q<HTMLTextAreaElement>("textarea").value).toBe("Keep me");
    expect(d.el.open).toBe(true);
  });

  it("shows chips only for modules that have something, with safe links", () => {
    expect(materialChips(course, 0)).toBeNull();
    course.plan = setMaterials(course.plan!, 0, [{ url: "https://a.co/", title: "<b>A</b>" }], "n");
    const el = materialChips(course, 0)!;
    const a = el.querySelector("a")!;
    expect([a.getAttribute("href"), a.target, a.rel]).toEqual(["https://a.co/", "_blank", "noopener noreferrer"]);
    expect(el.querySelector("b")).toBeNull();
    expect(el.querySelector("button")!.textContent).toBe("Notes");
  });
});
