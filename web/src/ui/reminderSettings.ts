import { errorMessage } from "../app";
import { LEADS, type Reminders } from "../reminders";
import { h, setChildren } from "./dom";
import { icon, type IconName } from "./icons";
import { toast } from "./toast";

/**
 * The session reminders setting: a switch, how long before, and a test.
 * Reminders are notifications where the browser allows them, and emails where
 * it doesn't, so the switch always works. Used in the account window and on
 * the Calendar; `id` keeps the two apart. Hidden until we know reminders are
 * set up on the server.
 */

const HOME_SCREEN = "in Safari, tap Share, then Add to Home Screen, and open KeepOnCourse from there.";

/** The text under the switch. */
export function reminderHelp(r: Pick<Reminders, "status" | "asking" | "email" | "usesEmail">): string {
  if (r.asking) {
    return "Your browser is asking whether to allow notifications. Choose Allow. If you don't see the question, click the bell or the site icon next to the web address and allow notifications there.";
  }
  if (r.status === "on") {
    return `You'll get a notification on this device before each study session, even when KeepOnCourse is closed.${r.email ? " You also get them by email." : ""}`;
  }
  if (r.email) {
    const why = { denied: " Notifications are blocked in this browser.", unsupported: " This browser can't show notifications.", install: ` For notifications on iPhone or iPad instead: ${HOME_SCREEN}` };
    return `You'll get an email before each study session.${why[r.status as keyof typeof why] ?? ""}`;
  }
  if (r.usesEmail) {
    if (r.status === "install") return `An email before each study session. For notifications on iPhone or iPad instead: ${HOME_SCREEN}`;
    return `An email before each study session, because ${r.status === "denied" ? "notifications are blocked in this browser" : "this browser can't show notifications"}.`;
  }
  switch (r.status) {
    case "install":
      return `On iPhone and iPad, reminders work once KeepOnCourse is on your Home Screen: ${HOME_SCREEN}`;
    case "denied":
      return "Notifications are blocked for KeepOnCourse. To allow them, click the icon next to the web address and turn notifications on, or use your phone's settings for this site. If this doesn't change, reload the page.";
    case "unsupported":
      return "This browser can't show notifications. Try Chrome, Edge, Firefox or Safari, outside a private window.";
    case "error":
      return "Couldn't load this setting.";
    default:
      return "A notification on this device before each study session. It works even when KeepOnCourse is closed.";
  }
}

export function createReminderSettings(reminders: Reminders, id: string) {
  const el = h("div", { class: "reminder-settings", attrs: { hidden: true } });

  const small = (key: string, iconName: IconName, label: string, run: () => Promise<void>, disabled = reminders.busy) => {
    const b = h(
      "button",
      {
        class: "btn btn-ghost btn-sm",
        attrs: { type: "button", id: `${id}-${key}`, disabled },
        on: {
          click: async () => {
            b.disabled = true;
            try {
              await run();
            } catch (error) {
              toast(errorMessage(error), { tone: "error" });
            } finally {
              b.disabled = false;
            }
          },
        },
      },
      icon(iconName, 16),
      h("span", {}, label),
    );
    return b;
  };

  const announce = () => {
    if (reminders.status === "on") toast("Session reminders are on for this device.", { tone: "success" });
    else if (reminders.email) toast("Session reminders are on. They'll come by email.", { tone: "success" });
  };

  function render() {
    const { status, busy, lead, asking, email, active } = reminders;
    el.hidden = status === "idle" || status === "unavailable" || (status === "loading" && el.childElementCount === 0);
    if (el.hidden || status === "loading") return;

    const refocus = el.contains(document.activeElement) ? document.activeElement?.id : undefined;
    const usable = status === "on" || status === "off" || email || reminders.usesEmail;
    const box = h("input", {
      attrs: { type: "checkbox", id: `${id}-switch`, checked: active, disabled: busy || !usable, "aria-describedby": `${id}-help` },
      on: {
        change: () => {
          // Straight from the tap: browsers only ask for permission then
          const turningOn = box.checked;
          const action = turningOn ? reminders.turnOn() : reminders.turnOff();
          action.then(
            () => {
              if (turningOn) announce();
              else if (!reminders.active) toast("Session reminders are off.", { tone: "success" });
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
    const test = async () => {
      const to = await reminders.sendTest();
      toast(
        to === null
          ? "Test sent. If it doesn't appear in a few seconds, check that your device allows notifications from this browser."
          : `Test sent to ${to}. If it doesn't arrive in a minute or two, check your spam folder.`,
        { tone: "success" },
      );
    };

    setChildren(
      el,
      h(
        "label",
        { class: "account-switch", attrs: { for: `${id}-switch` } },
        box,
        h(
          "span",
          {},
          h("strong", {}, "Session reminders"),
          h("span", { class: asking ? "reminder-asking" : "muted", attrs: { id: `${id}-help`, role: asking ? "status" : null } }, reminderHelp(reminders)),
        ),
      ),
      active && h("div", { class: "reminder-when" }, h("label", { class: "field-label", attrs: { for: `${id}-lead` } }, "Remind me"), when),
      active && small("test", status === "on" ? "bell" : "mail", "Send a test", test),
      // Emails are on, but this browser could show notifications
      email && status === "off" && small("push", "bell", "Use notifications on this device instead", () => reminders.turnOn().then(announce)),
      asking && reminders.emailAvailable && small("email", "mail", "Use email instead", () => reminders.useEmail(), false),
      status === "error" && small("retry", "refresh", "Try again", () => reminders.load()),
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
