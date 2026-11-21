import { seatLabel } from "./tickets.js";

const timeIST = (date) =>
  new Date(date).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
  });

const REASONS = {
  BAD_CODE: "This code is not a Seat Planner ticket, or it was altered.",
  UNKNOWN_TICKET: "No ticket matches this code.",
  CANCELLED: "This ticket was cancelled (the booking was refunded).",
  OTHER_EVENT: "This ticket is for a different event.",
  NOT_ASSIGNED: "You are not on this event's staff list.",
};

const where = (ticket) =>
  ticket ? [ticket.section?.name, seatLabel(ticket)].filter(Boolean).join(" · ") : "";

/**
 * What the gate shows for one answer from POST /scan. The browser decides nothing: it only turns
 * the server's verdict into words and a colour.
 * @returns {{ tone: "go" | "stop" | "wrong", headline: string, detail: string }}
 */
export function scanView(answer) {
  switch (answer?.result) {
    case "VALID":
      return { tone: "go", headline: "Valid: let them in", detail: where(answer.ticket) };
    case "ALREADY_USED":
      return {
        tone: "stop",
        headline: "Already used",
        detail: [
          answer.ticket?.usedAt ? `Scanned at ${timeIST(answer.ticket.usedAt)}` : "Scanned before",
          where(answer.ticket),
        ]
          .filter(Boolean)
          .join(" · "),
      };
    case "WRONG_EVENT":
      return { tone: "wrong", headline: "Wrong event", detail: REASONS[answer.reason] ?? "" };
    case "INVALID":
      return {
        tone: "stop",
        headline: "Not a valid ticket",
        detail: REASONS[answer.reason] ?? "",
      };
    default:
      return { tone: "wrong", headline: "Could not check", detail: "Try scanning again." };
  }
}

/**
 * The camera library reports the same code on every video frame while it is in view. This lets a
 * code through once, then ignores the same text for `windowMs` (a different code goes straight
 * through, so the next person in the queue is never held up).
 */
export function createRepeatFilter({ windowMs = 3000, now = () => Date.now() } = {}) {
  let last = null;
  let lastAt = -Infinity;
  return (text) => {
    const t = now();
    if (text === last && t - lastAt < windowMs) return false;
    last = text;
    lastAt = t;
    return true;
  };
}
