import { PURCHASE_LIMIT } from "@ticketing/shared";
import { Ticket } from "../tickets/ticket.model.js";
import { PurchaseCount } from "./purchaseCount.model.js";

export const limitOf = (event) => event?.maxTicketsPerBuyer ?? PURCHASE_LIMIT.DEFAULT;

/** Live tickets the buyer owns for the event (read inside the caller's transaction). */
export async function ticketsOwned(session, eventId, userId) {
  const counter = await PurchaseCount.findOne({ eventId, userId }, { tickets: 1 })
    .session(session)
    .lean();
  // No counter yet: count directly (covers tickets issued before the ledger existed).
  return (
    counter?.tickets ?? Ticket.countDocuments({ eventId, userId, isLive: true }).session(session)
  );
}

/**
 * Inside the ticket-issuing transaction: add `n` tickets to the buyer's count if that stays within
 * `limit`. Returns false (and changes nothing) if it would not.
 *
 * Two steps, both on the one counter document: create it if missing (seeded from the live tickets
 * that already exist), then a CONDITIONAL increment. Concurrent issuers write the same document, so
 * they conflict and retry one after another; none can pass a check the other already used up.
 */
export async function reserveTickets(session, { eventId, userId, n, limit }) {
  const existing = await PurchaseCount.exists({ eventId, userId }).session(session);
  if (!existing) {
    const live = await Ticket.countDocuments({ eventId, userId, isLive: true }).session(session);
    await PurchaseCount.updateOne(
      { eventId, userId },
      { $setOnInsert: { tickets: live } },
      { upsert: true, session },
    );
  }
  const r = await PurchaseCount.updateOne(
    { eventId, userId, tickets: { $lte: limit - n } },
    { $inc: { tickets: n } },
    { session },
  );
  return r.modifiedCount === 1;
}

/** Inside the transaction that cancels `n` of the buyer's live tickets (a support refund). */
export async function releaseTickets(session, { eventId, userId, n }) {
  await PurchaseCount.updateOne(
    { eventId, userId, tickets: { $gte: n } },
    { $inc: { tickets: -n } },
    { session },
  );
}
