const fmt = (opts) => new Intl.DateTimeFormat("en-IN", opts);
const DAY = fmt({ day: "2-digit" });
const MONTH = fmt({ month: "short" });
const WEEKDAY = fmt({ weekday: "short" });
const TIME = fmt({ hour: "2-digit", minute: "2-digit", hour12: false });
const FULL = fmt({ dateStyle: "full", timeStyle: "short" });

/** Pieces for ticket-stub style dates: { day: "16", month: "DEC", weekday: "WED", time: "20:00" }. */
export function dateParts(value) {
  const d = new Date(value);
  return {
    day: DAY.format(d),
    month: MONTH.format(d).toUpperCase(),
    weekday: WEEKDAY.format(d).toUpperCase(),
    time: TIME.format(d),
    full: FULL.format(d),
  };
}
