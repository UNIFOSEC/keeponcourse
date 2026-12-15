import { WEEKDAYS, type DayTimes } from "../plan";
import { h, setChildren } from "./dom";

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TIME = /^\d{2}:\d{2}$/;

/**
 * "When do you study?": one time for every study day, or a time for each.
 * Shared by the plan wizard and the schedule dialog.
 */
export function createTimeFields({ id, startTime, dayTimes, days, onChange }: { id: string; startTime: string; dayTimes?: DayTimes; days: number[]; onChange?: () => void }) {
  let usual = startTime;
  let own: DayTimes = { ...dayTimes };
  let perDay = Object.keys(own).length > 0;
  let shown = days;

  const el = h("div", { class: "field time-fields" });

  const timeInput = (label: string, value: string, set: (time: string) => void, inputId?: string) => {
    const input = h("input", {
      class: "input",
      attrs: { type: "time", value, id: inputId, "aria-label": inputId ? undefined : label },
      on: {
        input: () => {
          if (!TIME.test(input.value)) return;
          set(input.value);
          onChange?.();
        },
      },
    });
    return input;
  };

  function render() {
    const split = perDay && shown.length > 1;
    el.classList.toggle("is-split", split);
    const toggle = h("input", {
      attrs: { type: "checkbox", checked: split },
      on: {
        change: () => {
          perDay = toggle.checked;
          render();
          el.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
          onChange?.();
        },
      },
    });
    setChildren(
      el,
      split ? h("span", { class: "field-label" }, "Time") : h("label", { class: "field-label", attrs: { for: id } }, "Time"),
      split
        ? h(
            "div",
            { class: "time-days" },
            // Weeks read Monday to Sunday
            [...shown]
              .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
              .map((day) =>
                h(
                  "label",
                  { class: "time-day" },
                  h("span", { attrs: { "aria-hidden": "true" } }, WEEKDAYS[day]),
                  timeInput(`${WEEKDAY_NAMES[day]} time`, own[day] ?? usual, (time) => (own[day] = time)),
                ),
              ),
          )
        : timeInput("Time", usual, (time) => (usual = time), id),
      shown.length > 1 && h("label", { class: "time-toggle" }, toggle, "Different times on different days"),
    );
  }
  render();

  return {
    el,
    /** Study days changed: show their times. */
    setDays(next: number[]) {
      shown = next;
      render();
    },
    /** Sets the time for these weekdays, or the one time when they all share it. */
    set(times: DayTimes) {
      if (new Set(Object.values(times)).size > 1) perDay = true;
      if (perDay && shown.length > 1) own = { ...own, ...times };
      else usual = Object.values(times)[0] ?? usual;
      render();
      onChange?.();
    },
    get value(): { startTime: string; dayTimes?: DayTimes } {
      return perDay && shown.length > 1 ? { startTime: usual, dayTimes: own } : { startTime: shown.length === 1 && perDay ? (own[shown[0]] ?? usual) : usual };
    },
  };
}

export type TimeFields = ReturnType<typeof createTimeFields>;
