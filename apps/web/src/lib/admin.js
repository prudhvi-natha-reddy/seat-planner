/** Pure helpers for the admin pages (unit-tested). */
import { LEGACY_ROLE_MAP } from "@ticketing/shared";
import { formatCents } from "./money.js";

/** "?q=x&page=2" from an object, leaving out empty values (so URLs stay short and readable). */
export function toQuery(params) {
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== null && String(v).trim() !== "",
  );
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : "";
}

export const ACTION_LABELS = {
  ROLE_CHANGED: "Role changed",
  APPLICATION_APPROVED: "Application approved",
  APPLICATION_REJECTED: "Application rejected",
  HOLD_RELEASED: "Hold released",
  ORDER_REFUNDED: "Order refunded",
  REFUND_RETRIED: "Refund retried",
};

export const REFUND_STATE_LABELS = {
  PENDING: "Refund pending",
  PROCESSING: "Refund processing",
  SUCCEEDED: "Refunded",
  FAILED: "Refund failed",
};

/**
 * A role name as shown to admins. Audit rows written before the U1 role migration keep the old
 * names (buyer, staff), so those are labelled with the role they became.
 */
export const roleLabel = (role) =>
  Object.hasOwn(LEGACY_ROLE_MAP, role) ? `${role} (now ${LEGACY_ROLE_MAP[role]})` : String(role);

/** What an admin should know before changing a role (D4: leaving `user` ends gate access). */
export function roleChangeWarning(from, to) {
  const notes = [];
  if (from === "user") notes.push("They will also be removed from every event's staff list.");
  if (to === "admin") notes.push("Admins can change anyone's role and refund any order.");
  return notes.length ? notes.join(" ") : undefined;
}

/** One line saying what an audit record did, from its details (never trusts the shape blindly). */
export function describeAudit(entry) {
  const d = entry.details ?? {};
  switch (entry.action) {
    case "ROLE_CHANGED":
      return `${d.email ?? "Account"}: ${roleLabel(d.from)} → ${roleLabel(d.to)}${removedFrom(d)}`;
    case "APPLICATION_APPROVED":
      return `${d.organization ?? "Application"}: now an organizer${removedFrom(d)}`;
    case "APPLICATION_REJECTED":
      return `${d.organization ?? "Application"}: rejected`;
    case "HOLD_RELEASED":
      return `${d.seats ?? "?"} seat${d.seats === 1 ? "" : "s"} released`;
    case "ORDER_REFUNDED":
      return `${d.tickets ?? "?"} ticket${d.tickets === 1 ? "" : "s"} cancelled, payment ${d.paymentId ?? ""} refunded`.trim();
    case "REFUND_RETRIED":
      return `Retried refund of ${d.extraPayment ? "extra payment " : ""}${d.paymentId ?? "payment"}${d.previousError ? ` (was: ${d.previousError})` : ""}`;
    default:
      return entry.action;
  }
}

/** " (removed from 2 event staff lists)", or "" when there were none. */
const removedFrom = (d) =>
  d.removedAssignments
    ? ` (removed from ${d.removedAssignments} event staff list${d.removedAssignments === 1 ? "" : "s"})`
    : "";

/**
 * Upgrade U2 (D10): an event's paid sales on the admin Events list, e.g.
 * "3 tickets · 2 paid orders · ₹4,500" (PAID orders only, as in analytics).
 */
export function salesLine({ ticketsSold, orders, revenueCents }) {
  if (!orders) return "No paid orders";
  const n = (count, word) => `${count.toLocaleString("en-IN")} ${word}${count === 1 ? "" : "s"}`;
  return `${n(ticketsSold, "ticket")} · ${n(orders, "paid order")} · ${formatCents(revenueCents)}`;
}

/** "Page 2 of 5 · 93 results" */
export const pagerText = ({ page, pages, total }) =>
  `Page ${page} of ${pages} · ${total.toLocaleString("en-IN")} result${total === 1 ? "" : "s"}`;

export const MIN_REASON = 3;
export const reasonError = (text) =>
  text.trim().length >= MIN_REASON ? null : "Write a short reason: it goes in the audit log.";
