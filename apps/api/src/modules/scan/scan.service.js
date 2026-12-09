import { withTransaction } from "../../lib/db.js";
import { verifyTicketPayload } from "../../lib/hmac.js";
import { Event } from "../events/event.model.js";
import { EventStaff } from "../staff/eventStaff.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { describeTickets } from "../tickets/tickets.service.js";
import { ScanLog } from "./scanLog.model.js";

/**
 * Decides one scan. Everything happens here on the server: the browser only sends the text it read
 * from the QR code, so a modified scanner page cannot let anyone in.
 *
 * Order of checks: staff assignment (active: the event is not cancelled, D2), signature, ticket,
 * event, status. The decisive step is a
 * conditional update `{ _id, status: VALID } -> USED`. Inside a transaction, two simultaneous scans
 * of the same ticket both try to write that one document: MongoDB lets one commit and gives the
 * other a write conflict, `withTransaction` re-runs it, and the re-run sees USED, so exactly one
 * scan is VALID. The scan log row is written in the same transaction as the decision.
 *
 * @returns {Promise<{ result: string, reason: string | null, ticketId: string | null,
 *                     usedAt?: Date }>}
 */
async function decide(session, { staffId, eventId, ticketId, now }) {
  const assigned =
    (await EventStaff.exists({ eventId, staffId }).session(session)) &&
    (await Event.exists({ _id: eventId, status: { $ne: "cancelled" } }).session(session));
  if (!assigned) return { result: "WRONG_EVENT", reason: "NOT_ASSIGNED" };
  if (!ticketId) return { result: "INVALID", reason: "BAD_CODE" };

  const ticket = await Ticket.findById(ticketId, { eventId: 1, status: 1, isLive: 1, usedAt: 1 })
    .session(session)
    .lean();
  if (!ticket) return { result: "INVALID", reason: "UNKNOWN_TICKET" };
  if (String(ticket.eventId) !== String(eventId))
    return { result: "WRONG_EVENT", reason: "OTHER_EVENT" };
  if (ticket.status === "CANCELLED" || !ticket.isLive)
    return { result: "INVALID", reason: "CANCELLED" };
  if (ticket.status === "USED")
    return { result: "ALREADY_USED", reason: null, usedAt: ticket.usedAt };

  const r = await Ticket.updateOne(
    { _id: ticketId, status: "VALID", isLive: true },
    { $set: { status: "USED", usedAt: now } },
    { session },
  );
  // matchedCount 0 cannot normally happen here (a concurrent change is a write conflict, which
  // retries the whole transaction), but if it does, the ticket is not VALID any more.
  if (!r.matchedCount) return { result: "ALREADY_USED", reason: null };
  return { result: "VALID", reason: null, usedAt: now };
}

export async function scanTicket({ staff, eventId, payload, env, now = new Date() }) {
  const ticketId = verifyTicketPayload(payload, env.TICKET_QR_SECRET);
  const outcome = await withTransaction(async (session) => {
    const decision = await decide(session, { staffId: staff.id, eventId, ticketId, now });
    await ScanLog.create(
      [
        {
          eventId,
          staffId: staff.id,
          // Only a genuine (signed) id is stored; an unreadable code is logged as "no ticket".
          ticketId: ticketId ?? null,
          result: decision.result,
          reason: decision.reason,
          scannedAt: now,
        },
      ],
      { session },
    );
    return decision;
  });

  // What the gate shows. Seat details only when the ticket is for this event; never the buyer.
  const response = { result: outcome.result, reason: outcome.reason, ticket: null };
  if (outcome.result === "VALID" || outcome.result === "ALREADY_USED") {
    const [t] = await describeTickets([
      await Ticket.findById(ticketId, {
        orderId: 1,
        eventId: 1,
        seatId: 1,
        status: 1,
        usedAt: 1,
        createdAt: 1,
      }).lean(),
    ]);
    response.ticket = { _id: t._id, seat: t.seat, section: t.section, usedAt: t.usedAt };
  }
  return response;
}

/**
 * A user's own scans, newest first, for the events they can still work the gate for (D5): scans
 * at events they were removed from, or that were cancelled, are not listed.
 * @param {import("mongoose").Types.ObjectId[]} gateEventIds from requireGateAccess
 */
export async function listMyScans(staff, { eventId, page, limit }, gateEventIds) {
  const allowed = gateEventIds.map(String);
  if (eventId && !allowed.includes(String(eventId))) return { page, hasMore: false, scans: [] };
  const filter = { staffId: staff.id, eventId: eventId ?? { $in: gateEventIds } };
  const rows = await ScanLog.find(filter)
    .sort({ scannedAt: -1, _id: -1 })
    .skip((page - 1) * limit)
    .limit(limit + 1) // one extra row says whether there is a next page, without a count query
    .lean();
  const hasMore = rows.length > limit;
  const scans = rows.slice(0, limit);
  const ticketIds = scans.map((s) => s.ticketId).filter(Boolean);
  const described = ticketIds.length
    ? await describeTickets(
        await Ticket.find(
          { _id: { $in: ticketIds } },
          { orderId: 1, eventId: 1, seatId: 1, status: 1, usedAt: 1, createdAt: 1 },
        ).lean(),
      )
    : [];
  const byId = new Map(described.map((t) => [t._id, t]));
  return {
    page,
    hasMore,
    scans: scans.map((s) => {
      const t = s.ticketId ? byId.get(String(s.ticketId)) : null;
      return {
        _id: String(s._id),
        eventId: String(s.eventId),
        result: s.result,
        reason: s.reason,
        scannedAt: s.scannedAt,
        // Seat details only for this event's tickets (a WRONG_EVENT scan reveals nothing more).
        seat: t && t.event?._id === String(s.eventId) ? t.seat : null,
        section: t && t.event?._id === String(s.eventId) ? t.section : null,
      };
    }),
  };
}
