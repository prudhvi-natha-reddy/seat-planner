import { generateSeats, PURCHASE_LIMIT } from "@ticketing/shared";

/**
 * Pure helpers behind the organizer forms (unit-tested). Times: <input type="datetime-local"> works
 * in the browser's local time without a zone ("2026-12-20T19:30"); the API stores UTC ISO strings.
 */
const pad = (n) => String(n).padStart(2, "0");

export function toLocalInput(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "2026-12-20T19:30" (local) -> ISO string in UTC, or null if empty or invalid. */
export function fromLocalInput(value) {
  if (!value) return null;
  const d = new Date(value); // a date-time string without an offset is parsed as LOCAL time
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export const MAX_PRICE_RUPEES = 1_000_000;

/** "2499.5" -> 249950 paise. Integer arithmetic only; null if not a valid price. */
export function rupeesToPaise(input) {
  const s = String(input).trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return paise <= MAX_PRICE_RUPEES * 100 ? paise : null;
}

/** 249950 -> "2499.50", 250000 -> "2500". */
export function paiseToRupees(paise) {
  return paise % 100 === 0 ? String(paise / 100) : `${Math.floor(paise / 100)}.${pad(paise % 100)}`;
}

export const EMPTY_DETAILS = {
  title: "",
  venue: "",
  description: "",
  startsAt: "",
  salesOpenAt: "",
  salesCloseAt: "",
  maxTicketsPerBuyer: PURCHASE_LIMIT.DEFAULT,
};

export function eventToForm(event) {
  if (!event) return EMPTY_DETAILS;
  return {
    title: event.title,
    venue: event.venue,
    description: event.description ?? "",
    startsAt: toLocalInput(event.startsAt),
    salesOpenAt: toLocalInput(event.salesOpenAt),
    salesCloseAt: toLocalInput(event.salesCloseAt),
    maxTicketsPerBuyer: event.maxTicketsPerBuyer ?? PURCHASE_LIMIT.DEFAULT,
  };
}

/** Same rules as the API (sales open < sales close <= show), as friendly per-field messages. */
export function validateDetails(f) {
  const e = {};
  if (!f.title.trim()) e.title = "Give the show a title.";
  else if (f.title.trim().length > 120) e.title = "Keep the title under 120 characters.";
  if (!f.venue.trim()) e.venue = "Where is it happening?";
  else if (f.venue.trim().length > 160) e.venue = "Keep the venue under 160 characters.";
  if (f.description.length > 5000) e.description = "Keep the description under 5,000 characters.";
  const starts = fromLocalInput(f.startsAt);
  const opens = fromLocalInput(f.salesOpenAt);
  const closes = fromLocalInput(f.salesCloseAt);
  if (!starts) e.startsAt = "When does the show start?";
  if (!opens) e.salesOpenAt = "When do sales open?";
  if (!closes) e.salesCloseAt = "When do sales close?";
  const limit = f.maxTicketsPerBuyer;
  if (!Number.isInteger(limit) || limit < PURCHASE_LIMIT.MIN || limit > PURCHASE_LIMIT.MAX) {
    e.maxTicketsPerBuyer = `Between ${PURCHASE_LIMIT.MIN} and ${PURCHASE_LIMIT.MAX} tickets.`;
  }
  if (opens && closes && !(opens < closes)) e.salesCloseAt = "Sales must close after they open.";
  else if (closes && starts && !(closes <= starts)) {
    e.salesCloseAt = "Sales must close before the show starts.";
  }
  return e;
}

/** Rows x seats per tier, read back from the saved seats (the generator always makes rectangles). */
export function deriveMapConfig(sections, seats) {
  const shape = new Map(sections.map((s) => [s._id, { rows: new Set(), seatsPerRow: 0 }]));
  for (const seat of seats) {
    const t = shape.get(seat.sectionId);
    if (!t) continue;
    t.rows.add(seat.rowLabel);
    t.seatsPerRow = Math.max(t.seatsPerRow, seat.seatNumber);
  }
  return sections.map((s) => ({
    sectionId: s._id,
    rows: shape.get(s._id).rows.size,
    seatsPerRow: shape.get(s._id).seatsPerRow,
  }));
}

export const totalSeats = (config) => config.reduce((n, c) => n + c.rows * c.seatsPerRow, 0);

export const sameConfig = (a, b) =>
  a.length === b.length &&
  a.every(
    (c, i) =>
      c.sectionId === b[i].sectionId && c.rows === b[i].rows && c.seatsPerRow === b[i].seatsPerRow,
  );

/** The exact seats the server would generate, shaped like the public seat snapshot. */
export function previewSeats(config) {
  return generateSeats({
    eventId: "preview",
    sections: config.filter((c) => c.rows > 0 && c.seatsPerRow > 0),
  }).map((s, i) => ({
    seatId: `preview-${i}`,
    sectionId: s.sectionId,
    rowLabel: s.rowLabel,
    seatNumber: s.seatNumber,
    x: s.x,
    y: s.y,
    status: "available",
  }));
}
