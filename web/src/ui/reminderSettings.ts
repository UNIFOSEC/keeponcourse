import { errorMessage } from "../app";
import { LEADS, type Reminders } from "../reminders";
import { h, setChildren } from "./dom";
import { icon } from "./icons";
import { toast } from "./toast";

/**
 * The session reminders setting: a switch, how long before, and a test.
 * Used in the account window and on the Calendar; `id` keeps the two apart.
 * Hidden until we know reminders are set up on the server.
 */
export function createReminderSettings(reminders: Reminders, id: string) {
  const el = h("div", { class: "reminder-settings", attrs: { hidden: true } });

  const help = (): string => {
    switch (reminders.status) {
      case "install":
        return "On iPhone and iPad, reminders work once KeepOnCourse is on your Home Screen. In Safari, tap Share, then Add to Home Screen. Open it from there and turn reminders on.";
      case "denied":
        return "Notifications are blocked for KeepOnCourse. Allow them for this site in your browser's or phone's settings, then reload the page.";
      case "unsupported":
        return "This browser can't show notifications. Try Chrome, Edge, Firefox or Safari, outside a private window.";
      case "error":
        return "Couldn't load this setting.";
      default:
        return "A notification on this device before each study session. It works even when KeepOnCourse is closed.";
    }
  };

  function render() {
    const { status, busy, lead } = reminders;
    el.hidden = status === "idle" || status === "unavailable" || (status === "loading" && el.childElementCount === 0);
    if (el.hidden || status === "loading") return;

    const refocus = el.contains(document.activeElement) ? document.activeElement?.id : undefined;
    const on = status === "on";
    const box = h("input", {
      attrs: { type: "checkbox", id: `${id}-switch`, checked: on, disabled: busy || (status !== "on" && status !== "off"), "aria-describedby": `${id}-help` },
      on: {
        change: () => {
          // Straight from the tap: browsers only ask for permission then
          const turningOn = box.checked;
          const action = turningOn ? reminders.turnOn() : reminders.turnOff();
          action.then(
            () => {
              if (turningOn && reminders.status === "on") toast("Session reminders are on for this device.", { tone: "success" });
              else if (!turningOn && reminders.status === "off") toast("Session reminders are off for this device.", { tone: "success" });
            },
            (error) => toast(errorMessage(error), { tone: "error" }),
          );
        },
      },
    });
    const when = h(
      "select",
      {
        class: "input reminder-lead",
        attrs: { id: `${id}-lead`, disabled: busy },
        on: {
          change: () => void reminders.setLead(Number(when.value)).catch((error) => toast(errorMessage(error), { tone: "error" })),
        },
      },
      LEADS.map((l) => h("option", { attrs: { value: String(l.minutes), selected: l.minutes === lead } }, l.label)),
    );
    const test = h(
      "button",
      {
        class: "btn btn-ghost btn-sm",
        attrs: { type: "button", id: `${id}-test`, disabled: busy },
        on: {
          click: async () => {
            test.disabled = true;
            try {
              await reminders.sendTest();
              toast("Test sent. If it doesn't appear in a few seconds, check that your device allows notifications from this browser.", { tone: "success" });
            } catch (error) {
              toast(errorMessage(error), { tone: "error" });
            } finally {
              test.disabled = false;
            }
          },
        },
      },
      icon("bell", 16),
      h("span", {}, "Send a test"),
    );

    setChildren(
      el,
      h(
        "label",
        { class: "account-switch", attrs: { for: `${id}-switch` } },
        box,
        h("span", {}, h("strong", {}, "Session reminders"), h("span", { class: "muted", attrs: { id: `${id}-help` } }, help())),
      ),
      on && h("div", { class: "reminder-when" }, h("label", { class: "field-label", attrs: { for: `${id}-lead` } }, "Remind me"), when),
      on && test,
      status === "error" && h("button", { class: "btn btn-ghost btn-sm", attrs: { type: "button" }, on: { click: () => void reminders.load() } }, icon("refresh", 16), h("span", {}, "Try again")),
    );
    if (refocus) document.getElementById(refocus)?.focus();
  }

  const destroy = reminders.subscribe(render);
  render();

  return {
    el,
    /** Call when the setting comes into view */
    show: () => reminders.ensure(),
    destroy,
  };
}
