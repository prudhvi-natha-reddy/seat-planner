import mongoose from "mongoose";
import { HOLD_TTL_SECONDS, ACTIVE_HOLD_STATUSES } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { withTransaction, isDuplicateKeyError, onStringIndex } from "../../lib/db.js";
import { emitSeatChanges, emitHoldExpired } from "../../lib/seatEvents.js";
import { logger } from "../../lib/logger.js";
import { Order } from "../orders/order.model.js";
import { priceItems } from "../orders/orders.service.js";
import { Seat } from "../seats/seat.model.js";
import { Section } from "../events/section.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { SeatHold } from "./seatHold.model.js";
import { ticketsOwned, limitOf } from "../purchases/purchases.js";

/**
 * Thrown inside a transaction when a unique index rejects a write. The transaction is already aborted
 * at that point, so it is resolved (which seats? which order?) only after the transaction ends.
 */
class UniqueConflict extends Error {
  /** @param {"seats" | "activeHold" | "idempotency"} kind */
  constructor(kind) {
    super(`unique conflict: ${kind}`);
    this.kind = kind;
  }
}

const seatsUnavailable = (conflictingSeatIds) =>
  new AppError(
    409,
    "SEATS_UNAVAILABLE",
    conflictingSeatIds.length
      ? "Some seats are no longer available"
      : "Seat availability just changed. Please try again.",
    { conflictingSeatIds },
  );

const activeHoldExists = (orderId) =>
  new AppError(409, "ACTIVE_HOLD_EXISTS", "You already have seats on hold for this event", {
    orderId: orderId ? String(orderId) : null,
  });

const overLimit = (limit, owned) =>
  new AppError(
    409,
    "PURCHASE_LIMIT",
    owned
      ? `You can buy up to ${limit} tickets for this event and already have ${owned}.`
      : `You can buy up to ${limit} tickets for this event.`,
    { limit, owned, remaining: Math.max(0, limit - owned) },
  );

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** Seats among `seatIds` that are taken right now: actively held (by anyone) or sold. */
export async function takenSeats(eventId, seatIds, now, session) {
  // Sequential on purpose: operations inside one transaction must not run in parallel.
  const opts = session ? { session } : {};
  const held = await SeatHold.find(
    { eventId, seatId: { $in: seatIds }, expiresAt: { $gt: now } },
    { seatId: 1, _id: 0 },
    opts,
  ).lean();
  const sold = await Ticket.find(
    { eventId, seatId: { $in: seatIds }, isLive: true },
    { seatId: 1, _id: 0 },
    opts,
  ).lean();
  return new Set([...held, ...sold].map((d) => String(d.seatId)));
}

/**
 * Deletes ONLY the hold documents carrying this order's id (compare-and-delete: if someone else has
 * re-held one of these seats since our hold expired, their document has their orderId and survives).
 * Returns the order's seats that are genuinely free afterwards, for the broadcast.
 */
export async function dropHolds(session, order, now) {
  await SeatHold.deleteMany({ orderId: order._id }, { session });
  const seatIds = order.items.map((i) => String(i.seatId));
  const taken = await takenSeats(order.eventId, seatIds, now, session);
  return seatIds.filter((id) => !taken.has(id));
}

function assertOnSale(event, now) {
  if (event.status !== "published") {
    throw new AppError(409, "EVENT_NOT_ON_SALE", "Event is not on sale");
  }
  if (now < event.salesOpenAt || now > event.salesCloseAt) {
    throw new AppError(409, "EVENT_NOT_ON_SALE", "Sales are closed for this event");
  }
}

// Through the unique { userId, idempotencyKey } index, whose filter is { $type: "string" }.
const findByIdempotencyKey = (userId, idempotencyKey) =>
  Order.findOne({ userId, idempotencyKey: onStringIndex(idempotencyKey) }).lean();

/** Same key must mean same request; reusing a key for different seats is a client bug, not a retry. */
function replay(order, event, seatIds) {
  const sameRequest =
    String(order.eventId) === String(event._id) &&
    sameSet(
      order.items.map((i) => String(i.seatId)),
      seatIds,
    );
  if (!sameRequest) {
    throw new AppError(
      422,
      "IDEMPOTENCY_KEY_REUSED",
      "This Idempotency-Key was already used for a different request",
    );
  }
  return { order, replayed: true };
}

/**
 * Holds `seatIds` for `user` for HOLD_TTL_SECONDS. All seats or none.
 *
 * Why two parallel requests can never both win: both transactions insert a SeatHold document with
 * the same { eventId, seatId }. The unique index lets exactly one commit. The other fails with a
 * WriteConflict (retried automatically by withTransaction) and then with a duplicate-key error,
 * which aborts its whole transaction, so none of its seats and no order are written.
 *
 * @returns {Promise<{ order: object, replayed: boolean }>}
 */
export async function acquireHold({ user, event, seatIds, idempotencyKey, now = new Date() }) {
  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(user.id, idempotencyKey);
    if (existing) return replay(existing, event, seatIds);
  }
  assertOnSale(event, now);

  const seats = await Seat.find(
    { _id: { $in: seatIds }, eventId: event._id },
    { sectionId: 1 },
  ).lean();
  if (seats.length !== seatIds.length) {
    throw new AppError(400, "INVALID_SEAT", "Every seatId must belong to this event");
  }
  const sections = await Section.find({ eventId: event._id }, { priceCents: 1 }).lean();
  const { items, totalCents } = priceItems(seats, new Map(sections.map((s) => [String(s._id), s])));

  // Generated up front because the hold documents reference the order before it is inserted.
  const orderId = new mongoose.Types.ObjectId();
  const holdExpiresAt = new Date(now.getTime() + HOLD_TTL_SECONDS * 1000);
  let releasedFromStale = [];

  try {
    const order = await withTransaction(async (session) => {
      releasedFromStale = []; // reset: this function re-runs if the transaction is retried

      // 1. The user's own expired-but-not-yet-swept order must not block them (it would trip the
      //    one-active-hold index). Conditional update, so it is safe against the sweeper racing us.
      const stale = await Order.find(
        {
          userId: user.id,
          eventId: event._id,
          status: { $in: ACTIVE_HOLD_STATUSES },
          holdExpiresAt: { $lte: now },
        },
        { eventId: 1, items: 1 },
        { session },
      ).lean();
      for (const o of stale) {
        const r = await Order.updateOne(
          { _id: o._id, status: { $in: ACTIVE_HOLD_STATUSES } },
          { $set: { status: "EXPIRED" } },
          { session },
        );
        if (r.modifiedCount) releasedFromStale.push(...(await dropHolds(session, o, now)));
      }

      // 2. One active hold per user per event (also enforced by a unique index for races).
      const active = await Order.findOne(
        { userId: user.id, eventId: event._id, status: { $in: ACTIVE_HOLD_STATUSES } },
        { _id: 1 },
        { session },
      ).lean();
      if (active) throw activeHoldExists(active._id);

      // 2b. Purchase limit: tickets already owned plus this hold must fit. Checked again when the
      //     tickets are issued (payments.service), where a late payment could otherwise exceed it.
      const owned = await ticketsOwned(session, event._id, user.id);
      if (owned + seatIds.length > limitOf(event)) throw overLimit(limitOf(event), owned);

      // 3. Friendly pre-check: reports exactly which seats are taken in the common, non-racing case.
      const taken = await takenSeats(event._id, seatIds, now, session);
      if (taken.size) throw seatsUnavailable(seatIds.filter((id) => taken.has(id)));

      // 4. Expired holds on these seats are free; remove them so their unique keys can be reused.
      await SeatHold.deleteMany(
        { eventId: event._id, seatId: { $in: seatIds }, expiresAt: { $lte: now } },
        { session },
      );

      // 5. The decisive write. Racing requests for the same seat lose here.
      try {
        await SeatHold.insertMany(
          seatIds.map((seatId) => ({
            eventId: event._id,
            seatId,
            orderId,
            userId: user.id,
            expiresAt: holdExpiresAt,
          })),
          { session },
        );
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new UniqueConflict("seats");
        throw err; // keeps TransientTransactionError labels intact so the driver can retry
      }

      try {
        const [created] = await Order.create(
          [
            {
              _id: orderId,
              userId: user.id,
              eventId: event._id,
              items,
              totalCents,
              status: "PENDING",
              holdExpiresAt,
              ...(idempotencyKey ? { idempotencyKey } : {}),
            },
          ],
          { session },
        );
        return created.toObject();
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          throw new UniqueConflict(err.keyPattern?.idempotencyKey ? "idempotency" : "activeHold");
        }
        throw err;
      }
    });

    // Side effects only after commit (the transaction body may have run more than once).
    emitSeatChanges(
      event._id,
      releasedFromStale.filter((id) => !seatIds.includes(id)),
      "available",
    );
    emitSeatChanges(event._id, seatIds, "held");
    return { order, replayed: false };
  } catch (err) {
    const isConflict =
      err instanceof UniqueConflict || (err instanceof AppError && err.status === 409);
    if (!isConflict) throw err;

    // A retry that raced its own original (same Idempotency-Key): the original won, so return it.
    if (idempotencyKey) {
      const existing = await findByIdempotencyKey(user.id, idempotencyKey);
      if (existing) return replay(existing, event, seatIds);
    }
    if (err instanceof AppError) throw err;

    if (err.kind === "seats") {
      const taken = await takenSeats(event._id, seatIds, new Date());
      throw seatsUnavailable(seatIds.filter((id) => taken.has(id)));
    }
    if (err.kind === "activeHold") {
      const active = await Order.findOne(
        { userId: user.id, eventId: event._id, status: { $in: ACTIVE_HOLD_STATUSES } },
        { _id: 1 },
      ).lean();
      throw activeHoldExists(active?._id);
    }
    throw new AppError(409, "IDEMPOTENCY_CONFLICT", "This request is already being processed");
  }
}

/**
 * Buyer gives the seats back early: PENDING or PAYMENT_IN_PROGRESS -> CANCELLED (they may have closed
 * Razorpay's checkout without paying). If a payment still lands afterwards, the late-payment rules
 * apply (re-acquire or refund). Anything else is a 409.
 */
export async function releaseHold(order, now = new Date(), { alsoInTransaction } = {}) {
  const freed = await withTransaction(async (session) => {
    const r = await Order.updateOne(
      { _id: order._id, status: { $in: ACTIVE_HOLD_STATUSES } },
      { $set: { status: "CANCELLED" } },
      { session },
    );
    if (!r.modifiedCount) return null;
    const seats = await dropHolds(session, order, now);
    // An admin release records its audit entry here, so the release and its record are atomic.
    await alsoInTransaction?.(session);
    return seats;
  });
  if (freed === null) {
    throw new AppError(409, "ORDER_NOT_PENDING", "This order is no longer on hold");
  }
  emitSeatChanges(order.eventId, freed, "available");
  return Order.findById(order._id).lean();
}

/**
 * Marks active orders (PENDING, or PAYMENT_IN_PROGRESS at the end of its payment window) past their
 * hold time as EXPIRED and deletes their holds. Bookkeeping only:
 * seats already count as free the moment expiresAt passes. Safe to run in several processes at once,
 * because each expiry is a conditional update and only one process can flip a given order.
 * @returns {Promise<number>} how many orders this call expired
 */
export async function sweepExpiredHolds({
  now = new Date(),
  batchSize = 100,
  maxBatches = 10,
} = {}) {
  let expired = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const due = await Order.find(
      { status: { $in: ACTIVE_HOLD_STATUSES }, holdExpiresAt: { $lte: now } },
      { userId: 1, eventId: 1, items: 1 },
    )
      .sort({ holdExpiresAt: 1 })
      .limit(batchSize)
      .lean();

    for (const order of due) {
      try {
        const freed = await withTransaction(async (session) => {
          const r = await Order.updateOne(
            {
              _id: order._id,
              status: { $in: ACTIVE_HOLD_STATUSES },
              holdExpiresAt: { $lte: now },
            },
            { $set: { status: "EXPIRED" } },
            { session },
          );
          return r.modifiedCount ? dropHolds(session, order, now) : null;
        });
        if (freed === null) continue; // another process, a release or a payment got there first
        expired += 1;
        emitSeatChanges(order.eventId, freed, "available");
        emitHoldExpired(order.userId, order._id);
      } catch (err) {
        // One bad order must not stop the sweep for everyone else.
        logger.error({ err, orderId: String(order._id) }, "failed to expire order");
      }
    }
    if (due.length < batchSize) break;
  }
  return expired;
}
