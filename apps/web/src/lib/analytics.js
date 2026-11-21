/** Pure helpers for the organizer analytics page (unit-tested; no React, no DOM). */

const DAY = 86_400_000;
const toKey = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * The API lists only days that had sales. A chart over time needs the quiet days too (a gap is
 * information), so fill every calendar day from the first sale to the last with zeros.
 * Dates are already IST calendar days ("YYYY-MM-DD"); stepping by 24 h in UTC keeps them intact.
 */
export function fillDays(salesByDay) {
  if (!salesByDay.length) return [];
  const byDate = new Map(salesByDay.map((d) => [d.date, d]));
  const first = Date.parse(`${salesByDay[0].date}T00:00:00Z`);
  const last = Date.parse(`${salesByDay.at(-1).date}T00:00:00Z`);
  const days = [];
  for (let t = first; t <= last; t += DAY) {
    const date = toKey(t);
    days.push(byDate.get(date) ?? { date, orders: 0, tickets: 0, revenueCents: 0 });
  }
  return days;
}

/** A round axis maximum (1, 2 or 5 times a power of ten) at or above `value`, and its ticks. */
export function niceScale(value, tickCount = 4) {
  if (!(value > 0)) return { max: 1, ticks: [0, 1] };
  const rough = value / tickCount;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough);
  const max = Math.ceil(value / step) * step;
  const ticks = [];
  for (let v = 0; v <= max + step / 2; v += step) ticks.push(v);
  return { max, ticks };
}

/** Whole-number percentage of `part` in `whole` (0 when there is no whole). */
export const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** "21 Nov" from an IST calendar day key. */
export const dayLabel = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  });

/**
 * A percentage for display that never rounds a real non-zero share to "0%" (2 of 2,000 seats sold is
 * not "nothing sold"), nor an incomplete one to "100%".
 */
export function percentLabel(part, whole) {
  if (!(whole > 0)) return "0%";
  const p = percent(part, whole);
  if (p === 0 && part > 0) return "<1%";
  if (p === 100 && part < whole) return ">99%";
  return `${p}%`;
}
