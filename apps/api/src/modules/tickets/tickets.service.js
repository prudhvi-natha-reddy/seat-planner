import mongoose from "mongoose";
import { AppError } from "../../lib/errors.js";
import { signTicketPayload } from "../../lib/hmac.js";
import { Event } from "../events/event.model.js";
import { Section } from "../events/section.model.js";
import { Seat } from "../seats/seat.model.js";
import { Ticket } from "./ticket.model.js";

/** A buyer's "My tickets" list is bounded (6 seats per order; nobody has 500 live tickets). */
const MAX_TICKETS = 500;

const uniq = (values) => [...new Set(values.map(String))];

/**
 * Tickets with what a person needs to read them: event, row/seat, section. Three batched queries for
 * any number of tickets (no per-ticket lookups).
 */
export async function describeTickets(tickets) {
  const [events, seats] = await Promise.all([
    Event.find(
      { _id: { $in: uniq(tickets.map((t) => t.eventId)) } },
      { title: 1, venue: 1, startsAt: 1 },
    ).lean(),
    Seat.find(
      { _id: { $in: uniq(tickets.map((t) => t.seatId)) } },
      { rowLabel: 1, seatNumber: 1, sectionId: 1 },
    ).lean(),
  ]);
  const sections = await Section.find(
    { _id: { $in: uniq(seats.map((s) => s.sectionId)) } },
    { name: 1, color: 1 },
  ).lean();
  const byId = (docs) => new Map(docs.map((d) => [String(d._id), d]));
  const [eventMap, seatMap, sectionMap] = [byId(events), byId(seats), byId(sections)];

  return tickets.map((t) => {
    const ev = eventMap.get(String(t.eventId));
    const seat = seatMap.get(String(t.seatId));
    const section = seat && sectionMap.get(String(seat.sectionId));
    return {
      _id: String(t._id),
      orderId: String(t.orderId),
      status: t.status,
      usedAt: t.usedAt ?? null,
      createdAt: t.createdAt,
      event: ev
        ? { _id: String(ev._id), title: ev.title, venue: ev.venue, startsAt: ev.startsAt }
        : null,
      seat: seat ? { rowLabel: seat.rowLabel, seatNumber: seat.seatNumber } : null,
      section: section ? { name: section.name, color: section.color } : null,
    };
  });
}

export const seatLabel = (t) =>
  t.seat ? `Row ${t.seat.rowLabel} · Seat ${t.seat.seatNumber}` : "Seat";

export async function listMyTickets(userId) {
  const tickets = await Ticket.find(
    { userId },
    { orderId: 1, eventId: 1, seatId: 1, status: 1, usedAt: 1, createdAt: 1 },
  )
    .sort({ createdAt: -1 })
    .limit(MAX_TICKETS)
    .lean();
  return describeTickets(tickets);
}

/** Owner only; 404 for anyone else (a QR code is a credential, so not even admins get it). */
export async function getOwnedTicket(id, user) {
  const ticket = mongoose.isValidObjectId(id) ? await Ticket.findById(id).lean() : null;
  if (!ticket || String(ticket.userId) !== user.id) {
    throw new AppError(404, "NOT_FOUND", "Ticket not found");
  }
  return ticket;
}

export const qrPayloadFor = (ticketId, env) => signTicketPayload(ticketId, env.TICKET_QR_SECRET);
