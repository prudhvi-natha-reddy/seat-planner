import { ACTIVE_HOLD_STATUSES } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { withTransaction, isDuplicateKeyError, onStringIndex } from "../../lib/db.js";
import { emitSeatChanges, emitOrderUpdated } from "../../lib/seatEvents.js";
import { logger } from "../../lib/logger.js";
import { User } from "../auth/user.model.js";
import { Event } from "../events/event.model.js";
import { Order } from "../orders/order.model.js";
import { SeatHold } from "../holds/seatHold.model.js";
import { takenSeats, dropHolds } from "../holds/holds.service.js";
import { Ticket } from "../tickets/ticket.model.js";
import { enqueue } from "../outbox/outbox.js";
import { reserveTickets, limitOf } from "../purchases/purchases.js";
import { WebhookEvent } from "./webhookEvent.model.js";
import { ProcessedWebhook } from "./processedWebhook.model.js";
import { CURRENCY, RazorpayError } from "./razorpay.js";

/** Razorpay's smallest accepted order is ₹1. */
export const MIN_AMOUNT_CENTS = 100;
/**
 * How long after the payment window the reconcile check runs. Some methods (netbanking, UPI) can
 * take several minutes to finish after the buyer submits, so we give them time to settle first.
 */
export const RECONCILE_GRACE_MS = 15 * 60_000;

/** A unique index refused a re-acquired seat or a ticket. The transaction is already aborted. */
class SeatsGone extends Error {}
/** This webhook delivery was already processed (unique providerEventId). */
class DuplicateEvent extends Error {}

const holdExpired = () =>
  new AppError(409, "HOLD_EXPIRED", "Your hold has ended. Pick your seats again.");
const notPayable = () => new AppError(409, "ORDER_NOT_PAYABLE", "This order can no longer be paid");
const mismatch = () => new AppError(400, "PAYMENT_MISMATCH", "This payment is not for this order");

function providerDown(err) {
  logger.error({ err }, "razorpay call failed");
  return new AppError(
    502,
    "PAYMENT_PROVIDER_ERROR",
    "The payment provider could not be reached. Please try again.",
  );
}
async function provider(call) {
  try {
    return await call();
  } catch (err) {
    throw err instanceof RazorpayError ? providerDown(err) : err;
  }
}

/** The fields we use from a Razorpay payment entity. */
export const toPayment = (p) => ({
  id: p.id,
  orderId: p.order_id,
  amountCents: p.amount,
  currency: p.currency,
  method: p.method ?? null,
  status: p.status,
});

const paymentRecord = (payment, now) => ({
  providerPaymentId: payment.id,
  amountCents: payment.amountCents,
  method: payment.method,
  capturedAt: now,
});

/** An extra payment on an order that is already settled (MS-7), with the refund decided for it. */
const extraPaymentRecord = (payment, settledPaymentId, now) => ({
  providerPaymentId: payment.id,
  settledPaymentId,
  amountCents: payment.amountCents,
  currency: payment.currency ?? null,
  method: payment.method,
  capturedAt: now,
  detectedAt: now,
  refund: {
    reason: "DUPLICATE_PAYMENT",
    status: "PENDING",
    providerRefundId: null,
    amountCents: payment.amountCents,
    requestedAt: now,
    processedAt: null,
  },
});

/**
 * Checkout, payment confirmation and webhooks. Razorpay is the only provider.
 *
 * Who may mark an order PAID: only the server, after Razorpay itself vouched for the payment, by
 *  - a webhook whose body carries a valid HMAC from our webhook secret, or
 *  - the Checkout callback's signature (HMAC of "order|payment" with our key secret) AND the payment
 *    fetched back from Razorpay's API as captured.
 * An unsigned "it worked" from the browser is never enough. Both routes end in `settle`, which is
 * idempotent, so the callback and the webhook for one payment produce one set of tickets.
 *
 * @param {{ razorpay: ReturnType<import("./razorpay.js").createRazorpay>, env: object }} deps
 */
export function createPaymentsService({ razorpay, env }) {
  async function checkoutPayload(order) {
    const [buyer, event] = await Promise.all([
      User.findById(order.userId, { name: 1, email: 1 }).lean(),
      Event.findById(order.eventId, { title: 1 }).lean(),
    ]);
    const n = order.items.length;
    return {
      keyId: razorpay.keyId,
      providerOrderId: order.providerOrderId,
      amountCents: order.totalCents,
      currency: CURRENCY,
      name: "Seat Planner",
      description: `${n} seat${n === 1 ? "" : "s"} · ${event?.title ?? "Event"}`.slice(0, 250),
      prefill: { name: buyer?.name ?? "", email: buyer?.email ?? "" },
    };
  }

  /**
   * Opens payment for a held order: creates the Razorpay order (amount from OUR total, never the
   * client's), moves the order to PAYMENT_IN_PROGRESS and extends the hold ONCE to the end of the
   * payment window, so a buyer who opens checkout with 20 seconds left is not cut off mid-payment.
   * Calling it again returns the same Razorpay order without extending again.
   */
  async function startCheckout(order) {
    const timeIsUp = new Date(order.holdExpiresAt) <= new Date();
    if (order.status === "PAYMENT_IN_PROGRESS") {
      // Its window ended (the sweeper just has not run yet): paying now could only be refunded.
      if (timeIsUp) throw holdExpired();
      return { order, checkout: await checkoutPayload(order) };
    }
    if (order.status !== "PENDING") throw notPayable();
    if (timeIsUp) throw holdExpired();
    if (order.totalCents < MIN_AMOUNT_CENTS) {
      throw new AppError(422, "AMOUNT_TOO_SMALL", "Orders under ₹1 cannot be paid online");
    }

    const rzOrder = await provider(() =>
      razorpay.createOrder({
        amountCents: order.totalCents,
        receipt: String(order._id),
        notes: { orderId: String(order._id) },
      }),
    );
    if (rzOrder.amount !== order.totalCents || rzOrder.currency !== CURRENCY) {
      throw providerDown(new Error(`Razorpay order ${rzOrder.id} has the wrong amount`));
    }

    const now = new Date();
    const deadline = new Date(
      Math.max(
        new Date(order.holdExpiresAt).getTime(),
        now.getTime() + env.PAYMENT_WINDOW_SECONDS * 1000,
      ),
    );
    const opened = await withTransaction(async (session) => {
      const r = await Order.updateOne(
        { _id: order._id, status: "PENDING", holdExpiresAt: { $gt: now } },
        {
          $set: {
            status: "PAYMENT_IN_PROGRESS",
            providerOrderId: rzOrder.id,
            holdExpiresAt: deadline,
          },
        },
        { session },
      );
      if (!r.modifiedCount) return false;
      await SeatHold.updateMany(
        { orderId: order._id },
        { $set: { expiresAt: deadline } },
        { session },
      );
      // Safety net, queued now so it cannot be forgotten: after the window, ask Razorpay whether
      // this order was paid without us hearing about it (see reconcile).
      await enqueue(session, {
        type: "reconcile",
        payload: { providerOrderId: rzOrder.id },
        dedupeKey: `reconcile:${rzOrder.id}`,
        runAt: new Date(deadline.getTime() + RECONCILE_GRACE_MS),
      });
      return true;
    });

    const fresh = await Order.findById(order._id).lean();
    if (!opened) {
      // A parallel checkout (double click, second tab) got there first: hand out ITS Razorpay
      // order. Ours is never shown to anyone, so it can never be paid.
      if (fresh.status === "PAYMENT_IN_PROGRESS") {
        return { order: fresh, checkout: await checkoutPayload(fresh) };
      }
      throw ["PENDING", "EXPIRED"].includes(fresh.status) ? holdExpired() : notPayable();
    }
    return { order: fresh, checkout: await checkoutPayload(fresh) };
  }

  /** Captures an authorized payment (needed only when automatic capture is off in Razorpay). */
  async function capture(payment) {
    try {
      return toPayment(await razorpay.capturePayment(payment.id, payment.amountCents));
    } catch (err) {
      if (!(err instanceof RazorpayError)) throw err;
      // Captured meanwhile (automatic capture, or a parallel request): look again.
      const again = toPayment(await provider(() => razorpay.fetchPayment(payment.id)));
      if (again.status === "captured") return again;
      throw providerDown(err);
    }
  }

  /** The Checkout success callback, relayed by the browser. Verified, then settled. */
  async function verifyCheckout(order, body) {
    const {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = body;
    if (!order.providerOrderId || orderId !== order.providerOrderId) throw mismatch();
    if (!razorpay.verifyPaymentSignature({ orderId, paymentId, signature })) {
      throw new AppError(400, "INVALID_SIGNATURE", "The payment signature is invalid");
    }
    // The signature proves Razorpay issued this payment for this order. Its state (captured? how
    // much?) comes from Razorpay directly, server to server.
    let payment = toPayment(await provider(() => razorpay.fetchPayment(paymentId)));
    if (payment.orderId !== order.providerOrderId) throw mismatch();
    if (payment.status === "authorized") payment = await capture(payment);
    if (payment.status !== "captured") {
      throw new AppError(402, "PAYMENT_NOT_COMPLETED", "The payment was not completed");
    }
    return applyCapturedPayment(payment);
  }

  async function recordWebhook(session, webhook, summary, outcome, now) {
    try {
      // The permanent idempotency record first (kept after the summary is deleted at 90 days),
      // then the summary. Both in the caller's transaction: a duplicate of either aborts it.
      await ProcessedWebhook.create([{ _id: webhook.id, createdAt: now }], { session });
      await WebhookEvent.create(
        [
          {
            providerEventId: webhook.id,
            event: webhook.event,
            providerOrderId: summary?.orderId ?? null,
            providerPaymentId: summary?.id ?? null,
            providerRefundId: summary?.refundId ?? null,
            amountCents: summary?.amountCents ?? null,
            outcome,
            processedAt: now,
          },
        ],
        { session },
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new DuplicateEvent();
      throw err; // a WriteConflict with a parallel delivery keeps its retry label
    }
  }

  async function recordOnly(webhook, summary, outcome) {
    try {
      await withTransaction((session) =>
        recordWebhook(session, webhook, summary, outcome, new Date()),
      );
      return { outcome, order: null };
    } catch (err) {
      if (err instanceof DuplicateEvent) return { outcome: "DUPLICATE", order: null };
      throw err;
    }
  }

  /** Paid, but we cannot deliver: give the money back (via the outbox) and free any held seats. */
  async function refundOrder(session, order, payment, reason, now) {
    const freed = await dropHolds(session, order, now);
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: "REFUNDED",
          payment: paymentRecord(payment, now),
          refund: {
            reason,
            status: "PENDING",
            providerPaymentId: payment.id,
            amountCents: payment.amountCents,
            requestedAt: now,
          },
        },
      },
      { session },
    );
    const orderId = String(order._id);
    await enqueue(session, {
      type: "refund",
      payload: { orderId, paymentId: payment.id, amountCents: payment.amountCents, reason },
      dedupeKey: `refund:${payment.id}`,
    });
    await enqueue(session, {
      type: "email",
      payload: { kind: "refund", orderId },
      dedupeKey: `email:refund:${orderId}`,
    });
    // Only an order that was still holding seats frees anything that viewers would see change.
    const wasHolding = ACTIVE_HOLD_STATUSES.includes(order.status);
    return { outcome: "REFUNDED", reason, sold: [], freed: wasHolding ? freed : [] };
  }

  /** Tickets for every seat, or (via SeatsGone / a pre-check) the refund path. */
  async function fulfil(session, order, payment, now, event) {
    const seatIds = order.items.map((i) => String(i.seatId));
    const own = await SeatHold.find(
      { orderId: order._id },
      { seatId: 1, _id: 0 },
      { session },
    ).lean();
    const ownIds = new Set(own.map((h) => String(h.seatId)));
    const missing = seatIds.filter((id) => !ownIds.has(id));

    if (missing.length) {
      // Late payment: the hold expired or was released first. Take the seats again exactly the way a
      // new hold would (a hold document per seat, so the unique index arbitrates), which means a buyer
      // who holds one of these seats right now keeps it, and this payment is refunded instead.
      const taken = await takenSeats(order.eventId, missing, now, session);
      if (taken.size) return refundOrder(session, order, payment, "SEATS_TAKEN", now);
      await SeatHold.deleteMany(
        { eventId: order.eventId, seatId: { $in: missing }, expiresAt: { $lte: now } },
        { session },
      );
      try {
        await SeatHold.insertMany(
          missing.map((seatId) => ({
            eventId: order.eventId,
            seatId,
            orderId: order._id,
            userId: order.userId,
            expiresAt: now,
          })),
          { session },
        );
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new SeatsGone();
        throw err;
      }
    }

    // Purchase limit, enforced where tickets are issued: a late payment, or two of the buyer's orders
    // settling at once, must not take them past it. Conflict-safe (one counter document, see
    // purchases.js); over the limit, the payment is refunded instead.
    const withinLimit = await reserveTickets(session, {
      eventId: order.eventId,
      userId: order.userId,
      n: seatIds.length,
      limit: limitOf(event),
    });
    if (!withinLimit) return refundOrder(session, order, payment, "PURCHASE_LIMIT", now);

    await SeatHold.deleteMany({ orderId: order._id }, { session });
    try {
      // The final guard: at most one live ticket per seat, whatever happened above.
      await Ticket.insertMany(
        seatIds.map((seatId) => ({
          orderId: order._id,
          eventId: order.eventId,
          seatId,
          userId: order.userId,
        })),
        { session },
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new SeatsGone();
      throw err;
    }
    await Order.updateOne(
      { _id: order._id },
      { $set: { status: "PAID", payment: paymentRecord(payment, now) } },
      { session },
    );
    await enqueue(session, {
      type: "email",
      payload: { kind: "tickets", orderId: String(order._id) },
      dedupeKey: `email:tickets:${order._id}`,
    });
    return { outcome: "PAID", sold: seatIds, freed: [] };
  }

  /**
   * One transaction: decide what this captured payment means for the order, apply it, queue the
   * refund/email, and (for webhooks) record the delivery. Re-runnable: the driver retries the whole
   * function on a write conflict, and nothing outside the database happens in here.
   */
  async function settle(session, orderId, payment, webhook, forcedReason) {
    const now = new Date();
    const order = await Order.findById(orderId, null, { session }).lean();
    let result;
    if (order.status === "PAID" || order.status === "REFUNDED") {
      const settledBy =
        order.status === "PAID"
          ? order.payment?.providerPaymentId
          : order.refund?.providerPaymentId;
      if (settledBy === payment.id) {
        result = { outcome: `ALREADY_${order.status}`, sold: [], freed: [] };
      } else {
        // Settled by a different payment (the buyer somehow paid twice): never keep the extra money.
        // Recorded on the order, once (MS-7): the `$ne` guard is what keeps one entry per payment
        // within this order (a unique multikey index only separates documents), and a concurrent
        // settle of the same payment write-conflicts, retries and then finds it recorded. Only a
        // newly recorded payment queues a refund, so neither a later webhook, the callback, nor a
        // retry after its job has been deleted (90 days) can queue a second one.
        const recorded = await Order.updateOne(
          { _id: orderId, "extraPayments.providerPaymentId": { $ne: payment.id } },
          { $push: { extraPayments: extraPaymentRecord(payment, settledBy, now) } },
          { session },
        );
        if (recorded.modifiedCount === 1) {
          logger.warn(
            { orderId: String(orderId), paymentId: payment.id },
            "second payment refunded",
          );
          await enqueue(session, {
            type: "refund",
            payload: {
              // The refund handler updates this payment's entry in the order's extraPayments; the
              // order's own payment, status and refund are left alone.
              orderId: String(orderId),
              paymentId: payment.id,
              amountCents: payment.amountCents,
              reason: "DUPLICATE_PAYMENT",
            },
            dedupeKey: `refund:${payment.id}`,
          });
        }
        result = { outcome: "DUPLICATE_PAYMENT_REFUNDED", sold: [], freed: [] };
      }
    } else {
      const event = await Event.findById(
        order.eventId,
        { status: 1, maxTicketsPerBuyer: 1 },
        { session },
      ).lean();
      const reason =
        forcedReason ??
        (payment.amountCents !== order.totalCents || payment.currency !== CURRENCY
          ? "AMOUNT_MISMATCH"
          : event?.status !== "published"
            ? "EVENT_UNAVAILABLE"
            : null);
      result = reason
        ? await refundOrder(session, order, payment, reason, now)
        : await fulfil(session, order, payment, now, event);
    }
    if (webhook) await recordWebhook(session, webhook, payment, result.outcome, now);
    return { ...result, orderId: order._id, userId: order.userId, eventId: order.eventId };
  }

  /** After commit only: tell seat-map viewers and the buyer's open tabs. */
  function announce(r) {
    if (r.outcome === "PAID") emitSeatChanges(r.eventId, r.sold, "sold");
    if (r.freed.length) emitSeatChanges(r.eventId, r.freed, "available");
    if (r.outcome === "PAID" || r.outcome === "REFUNDED") {
      emitOrderUpdated(r.userId, r.orderId, r.outcome);
    }
  }

  /** @returns {Promise<{ outcome: string, order: object | null }>} */
  async function applyCapturedPayment(payment, webhook = null) {
    const found = await Order.findOne(
      { providerOrderId: onStringIndex(payment.orderId) },
      { _id: 1 },
    ).lean();
    if (!found) {
      // Not one of ours (another integration on the same Razorpay account): acknowledge and move on.
      if (webhook) return recordOnly(webhook, payment, "UNKNOWN_ORDER");
      return { outcome: "UNKNOWN_ORDER", order: null };
    }
    let result;
    try {
      try {
        result = await withTransaction((s) => settle(s, found._id, payment, webhook, null));
      } catch (err) {
        if (!(err instanceof SeatsGone)) throw err;
        // A unique index refused a seat and rolled everything back. Decide again: refund.
        result = await withTransaction((s) =>
          settle(s, found._id, payment, webhook, "SEATS_TAKEN"),
        );
      }
    } catch (err) {
      if (!(err instanceof DuplicateEvent)) throw err;
      return { outcome: "DUPLICATE", order: await Order.findById(found._id).lean() };
    }
    announce(result);
    if (result.outcome === "REFUNDED") {
      logger.warn({ orderId: String(found._id), reason: result.reason }, "paid order refunded");
    }
    return { outcome: result.outcome, order: await Order.findById(found._id).lean() };
  }

  /**
   * Safety net for a confirmation that never arrived: the browser callback was lost (tab closed
   * right after paying) AND no webhook came (not configured, or failing for longer than Razorpay
   * retries). Runs from the outbox once the payment window is over: asks Razorpay for the order's
   * payments and settles each captured one exactly as a webhook would (tickets, or a refund).
   * Idempotent, like everything that reaches `settle`.
   */
  async function reconcile(providerOrderId) {
    const order = await Order.findOne(
      { providerOrderId: onStringIndex(providerOrderId) },
      { status: 1 },
    ).lean();
    // Settled already: nothing to look for. (Checkout takes no new payment on a paid order; an extra
    // one that still lands, such as a late bank authorization, is refunded by settle on its webhook.)
    if (!order || order.status === "PAID" || order.status === "REFUNDED") return;
    const { items = [] } = await razorpay.fetchOrderPayments(providerOrderId);
    let stillRunning = false;
    for (const entity of items) {
      let payment = toPayment(entity);
      if (payment.status === "authorized") payment = await capture(payment);
      if (payment.status === "captured") await applyCapturedPayment(payment);
      else if (payment.status === "created") stillRunning = true;
    }
    // A payment the buyer started but the bank has not finished: throwing makes the outbox retry
    // later (with backoff), which is exactly "look again in a while".
    if (stillRunning) throw new Error(`a payment for ${providerOrderId} is still in progress`);
  }

  /**
   * A refund webhook for an extra payment's refund: updates that entry of the order's
   * extraPayments, only forward (a late "failed" never undoes "processed"). Returns whether one
   * matched. The plain equality on the payment id reads the extra-payment index; $elemMatch and the
   * array filter pick the same entry, in the state that allows the change.
   */
  async function applyExtraRefund(session, refund, processed, now) {
    const paymentId = String(refund.payment_id); // a value, never an operator
    const allowed = processed ? { $ne: "SUCCEEDED" } : { $in: ["PENDING", "PROCESSING"] };
    const set = (field, value) => [`extraPayments.$[p].refund.${field}`, value];
    const r = await Order.updateOne(
      {
        "extraPayments.providerPaymentId": paymentId,
        extraPayments: { $elemMatch: { providerPaymentId: paymentId, "refund.status": allowed } },
      },
      {
        $set: Object.fromEntries([
          set("providerRefundId", String(refund.id)),
          set("status", processed ? "SUCCEEDED" : "FAILED"),
          ...(processed ? [set("processedAt", now)] : []),
        ]),
      },
      {
        session,
        arrayFilters: [{ "p.providerPaymentId": paymentId, "p.refund.status": allowed }],
      },
    );
    return r.matchedCount > 0;
  }

  async function applyRefundWebhook(refund, webhook) {
    if (!refund?.id || !refund.payment_id) return recordOnly(webhook, null, "IGNORED");
    const processed = webhook.event === "refund.processed";
    const summary = { id: refund.payment_id, refundId: refund.id, amountCents: refund.amount };
    try {
      const outcome = await withTransaction(async (session) => {
        const now = new Date();
        const mine = { "refund.providerPaymentId": onStringIndex(refund.payment_id) };
        const r = await Order.updateOne(
          // A late "failed" must not undo a refund already known to be processed.
          processed
            ? { ...mine, "refund.status": { $ne: "SUCCEEDED" } }
            : { ...mine, "refund.status": { $in: ["PENDING", "PROCESSING"] } },
          {
            $set: {
              "refund.providerRefundId": refund.id,
              "refund.status": processed ? "SUCCEEDED" : "FAILED",
              ...(processed ? { "refund.processedAt": now } : {}),
            },
          },
          { session },
        );
        // Not an order's own refund: the refund of an extra payment (MS-7), same forward-only rule.
        const matched = r.matchedCount || (await applyExtraRefund(session, refund, processed, now));
        const result = !matched
          ? "UNKNOWN_ORDER"
          : processed
            ? "REFUND_PROCESSED"
            : "REFUND_FAILED";
        await recordWebhook(session, webhook, summary, result, now);
        return result;
      });
      if (outcome === "REFUND_FAILED")
        logger.error({ refund: refund.id }, "Razorpay refund failed");
      return { outcome, order: null };
    } catch (err) {
      if (err instanceof DuplicateEvent) return { outcome: "DUPLICATE", order: null };
      throw err;
    }
  }

  /**
   * POST /webhooks/razorpay. The signature covers the exact raw bytes, so this gets the unparsed body.
   * Any 2xx tells Razorpay "done"; a 5xx makes it retry later, which is what we want on a DB error.
   */
  async function handleWebhook({ rawBody, signature, eventId }) {
    if (!Buffer.isBuffer(rawBody) || !razorpay.verifyWebhookSignature(rawBody, signature)) {
      throw new AppError(400, "INVALID_SIGNATURE", "Invalid webhook signature");
    }
    if (typeof eventId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(eventId)) {
      throw new AppError(400, "INVALID_WEBHOOK", "Missing x-razorpay-event-id");
    }
    let body;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new AppError(400, "INVALID_WEBHOOK", "Body is not JSON");
    }
    // Cheap exit for redeliveries; the unique keys inside the transaction are the real guarantee.
    // The permanent record answers for any age; the summary also answers for rows written before
    // permanent records existed (the purge records their ids before it deletes them).
    if (
      (await ProcessedWebhook.exists({ _id: eventId })) ||
      (await WebhookEvent.exists({ providerEventId: eventId }))
    ) {
      return { outcome: "DUPLICATE", order: null };
    }

    const webhook = { id: eventId, event: String(body?.event ?? "unknown").slice(0, 100) };
    const entity = body?.payload?.payment?.entity;
    const payment = entity?.id && entity.order_id ? toPayment(entity) : null;
    switch (webhook.event) {
      case "payment.captured":
      case "order.paid":
        if (payment?.status === "captured") return applyCapturedPayment(payment, webhook);
        return recordOnly(webhook, payment, "IGNORED");
      case "refund.processed":
      case "refund.failed":
        return applyRefundWebhook(body.payload?.refund?.entity, webhook);
      default:
        // payment.failed and the rest: nothing to change (the buyer may retry in the same checkout).
        return recordOnly(webhook, payment, "IGNORED");
    }
  }

  return { startCheckout, verifyCheckout, handleWebhook, applyCapturedPayment, reconcile };
}
