import { errorMessage, type App } from "../app";
import { hasMaterials, linkLabel, materialsFit, normalizeUrl, PLAN_LIMITS, setMaterials, type ModuleLink, type PlanModule } from "../plan";
import type { Course } from "../types";
import { h, setChildren } from "./dom";
import { icon } from "./icons";
import { quizChip } from "./quizDialog";
import { toast } from "./toast";

/**
 * A module's links (the lecture, the reading, the exercises) and the
 * learner's own notes: small chips wherever a session is shown, and one
 * dialog to edit them.
 */

let controller: ReturnType<typeof createMaterialsDialog> | null = null;

/** Sets up the dialog once, when the app starts. */
export function initMaterials(app: App): void {
  if (controller) return;
  controller = createMaterialsDialog(app);
  document.body.append(controller.el);
}

export function openMaterials(course: Course, index: number): void {
  controller?.open(course, index);
}

/** Links open in a new tab, so the app (and a running timer) stays where it is. */
export function linkChips(module: PlanModule): HTMLElement[] {
  return (module.links ?? []).map((link) =>
    h(
      "a",
      { class: "material-chip", attrs: { href: link.url, target: "_blank", rel: "noopener noreferrer", title: link.url } },
      icon("link", 13),
      h("span", {}, linkLabel(link)),
      h("span", { class: "sr-only" }, " (opens in a new tab)"),
    ),
  );
}

/** A module's links, a Notes button when it has notes, and Quiz me on exam reviews. Nothing when there's none of these. */
export function materialChips(course: Course, index: number): HTMLElement | null {
  const module = course.plan?.modules[index];
  if (!module) return null;
  const quiz = quizChip(course, index);
  if (!quiz && !hasMaterials(module)) return null;
  return h(
    "div",
    { class: "materials" },
    quiz,
    linkChips(module),
    module.notes &&
      h(
        "button",
        { class: "material-chip", attrs: { type: "button", "aria-label": `Notes for "${module.title}"` }, on: { click: () => openMaterials(course, index) } },
        icon("fileText", 13),
        h("span", {}, "Notes"),
      ),
  );
}

export function createMaterialsDialog(app: App) {
  let courseId = 0;
  let module: PlanModule | null = null;
  let moduleIndex = 0;
  let rows: { title: string; url: string }[] = [];
  let before = "";
  let busy = false;
  let confirming = false;
  let openerId = "";

  const subtitle = h("p", { class: "materials-for" });
  const list = h("ul", { class: "materials-links" });
  const notes = h("textarea", {
    class: "input textarea",
    attrs: { id: "materials-notes", rows: 7, maxlength: PLAN_LIMITS.notes, placeholder: "Key ideas, questions to ask, where you stopped…", "aria-describedby": "materials-count" },
    on: { input: () => changed() },
  });
  const count = h("span", { class: "field-counter", attrs: { id: "materials-count" } });
  const message = h("p", { class: "field-error", attrs: { role: "alert" } });
  const add = h("button", { class: "btn btn-secondary btn-sm", attrs: { type: "button" }, on: { click: () => addRow() } }, icon("plus", 16), h("span", {}, "Add link"));
  const cancel = h("button", { class: "btn btn-ghost", attrs: { type: "button" }, on: { click: () => close() } });
  const save = h("button", { class: "btn btn-primary", attrs: { type: "submit" } }, h("span", {}, "Save"));

  const dialog: HTMLDialogElement = h(
    "dialog",
    {
      class: "modal",
      attrs: { "aria-labelledby": "materials-title" },
      on: {
        click: (event) => {
          // A stray click outside never throws away what was typed
          if (event.target === dialog && !dirty()) close();
        },
        cancel: (event) => {
          event.preventDefault();
          close();
        },
        // The button that opened this was redrawn if something was saved
        close: () => {
          if (openerId) document.getElementById(openerId)?.focus();
        },
      },
    },
    h(
      "form",
      {
        class: "modal-form",
        attrs: { novalidate: true },
        on: {
          submit: (event) => {
            event.preventDefault();
            void onSave();
          },
        },
      },
      h(
        "header",
        { class: "modal-head" },
        h("h2", { attrs: { id: "materials-title" } }, "Links and notes"),
        h("button", { class: "icon-btn", attrs: { type: "button", "aria-label": "Close" }, on: { click: () => close() } }, icon("x", 18)),
      ),
      h(
        "div",
        { class: "modal-body" },
        subtitle,
        h("div", { class: "plan-section-head" }, h("h3", {}, "Links"), add),
        list,
        h("div", { class: "field" }, h("div", { class: "field-label-row" }, h("label", { class: "field-label", attrs: { for: "materials-notes" } }, "Notes"), count), notes),
        message,
      ),
      h("footer", { class: "modal-foot" }, cancel, h("span", { class: "spacer" }), save),
    ),
  );

  const snapshot = () => JSON.stringify([rows.filter((r) => r.url.trim() || r.title.trim()), notes.value]);
  const dirty = () => snapshot() !== before;

  function changed() {
    confirming = false;
    cancel.textContent = "Cancel";
    message.textContent = "";
    count.textContent = `${notes.value.length} / ${PLAN_LIMITS.notes}`;
  }

  function renderRows() {
    add.hidden = rows.length >= PLAN_LIMITS.links;
    setChildren(
      list,
      rows.map((row, i) => {
        const url = h("input", {
          class: "input",
          attrs: { type: "text", inputmode: "url", autocapitalize: "off", autocomplete: "off", spellcheck: "false", maxlength: PLAN_LIMITS.url, value: row.url, placeholder: "Paste a link", "aria-label": `Link ${i + 1} address` },
          on: {
            input: () => {
              row.url = url.value;
              url.removeAttribute("aria-invalid");
              changed();
            },
          },
        });
        const title = h("input", {
          class: "input",
          attrs: { type: "text", autocomplete: "off", maxlength: PLAN_LIMITS.linkTitle, value: row.title, placeholder: "Name (optional)", "aria-label": `Link ${i + 1} name` },
          on: {
            input: () => {
              row.title = title.value;
              changed();
            },
          },
        });
        return h(
          "li",
          {},
          url,
          title,
          h(
            "button",
            {
              class: "icon-btn icon-btn-danger",
              attrs: { type: "button", "aria-label": `Remove link ${i + 1}` },
              on: {
                click: () => {
                  rows.splice(i, 1);
                  if (!rows.length) rows.push({ title: "", url: "" });
                  renderRows();
                  changed();
                  urlInput(Math.min(i, rows.length - 1))?.focus();
                },
              },
            },
            icon("x", 16),
          ),
        );
      }),
    );
  }

  const urlInput = (i: number) => list.children[i]?.querySelector("input");

  function addRow() {
    if (rows.length >= PLAN_LIMITS.links) return;
    rows.push({ title: "", url: "" });
    renderRows();
    changed();
    urlInput(rows.length - 1)?.focus();
  }

  function close() {
    if (busy) return;
    if (dirty() && !confirming) {
      confirming = true;
      message.textContent = "You have changes that aren't saved.";
      cancel.textContent = "Discard changes";
      cancel.focus();
      return;
    }
    dialog.close();
  }

  async function onSave() {
    if (busy || !module) return;
    const links: ModuleLink[] = [];
    for (const [i, row] of rows.entries()) {
      if (!row.url.trim() && !row.title.trim()) continue;
      const url = normalizeUrl(row.url);
      if (!url) {
        message.textContent = row.url.trim() ? "That link doesn't look right. It should be a web address, like https://example.com/lesson." : "Add the address for that link, or remove it.";
        urlInput(i)?.setAttribute("aria-invalid", "true");
        urlInput(i)?.focus();
        return;
      }
      const title = row.title.trim();
      links.push(title ? { url, title } : { url });
    }
    // The plan may have changed since the dialog opened (a session finished, another device)
    const title = module.title;
    const plan = app.courses.find((c) => c.id === courseId)?.plan;
    const index = plan?.modules[moduleIndex]?.title === title ? moduleIndex : (plan?.modules.findIndex((m) => m.title === title) ?? -1);
    if (!plan || index < 0) {
      message.textContent = "This module isn't in the plan any more. Copy your notes before you close this.";
      return;
    }
    const updated = setMaterials(plan, index, links, notes.value);
    if (!materialsFit(updated)) {
      message.textContent = "This plan's notes are full. Shorten these, or clear out notes from a module you've finished.";
      return;
    }
    busy = true;
    save.disabled = true;
    save.classList.add("loading");
    try {
      await app.update(courseId, { plan: updated });
      dialog.close();
      toast("Links and notes saved", { tone: "success" });
    } catch (error) {
      message.textContent = errorMessage(error);
    } finally {
      busy = false;
      save.disabled = false;
      save.classList.remove("loading");
    }
  }

  function open(course: Course, index: number) {
    module = course.plan?.modules[index] ?? null;
    if (!module || dialog.open) return;
    openerId = document.activeElement?.id ?? "";
    courseId = course.id;
    moduleIndex = index;
    subtitle.textContent = `${module.title} · ${course.name}`;
    rows = (module.links ?? []).map((l) => ({ title: l.title ?? "", url: l.url }));
    if (!rows.length) rows.push({ title: "", url: "" });
    notes.value = module.notes ?? "";
    before = snapshot();
    renderRows();
    changed();
    dialog.showModal();
    // Reading notes shouldn't bring up a phone's keyboard, so only start typing in an empty one
    if (hasMaterials(module)) dialog.querySelector<HTMLElement>(".icon-btn")?.focus();
    else urlInput(0)?.focus();
  }

  return { el: dialog, open };
}
