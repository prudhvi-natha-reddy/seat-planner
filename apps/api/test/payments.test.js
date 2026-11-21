import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  env,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { createRazorpayMock, RZP } from "./razorpayMock.js";
import { Order } from "../src/modules/orders/order.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { WebhookEvent } from "../src/modules/payments/webhookEvent.model.js";
import { OutboxJob } from "../src/modules/outbox/outboxJob.model.js";
import { sweepExpiredHolds } from "../src/modules/holds/holds.service.js";
import { runOutboxOnce } from "../src/modules/outbox/outbox.js";
import { createOutboxHandlers } from "../src/modules/outbox/outbox.handlers.js";
import {
  createPaymentsService,
  RECONCILE_GRACE_MS,
} from "../src/modules/payments/payments.service.js";
import { seatEvents } from "../src/lib/seatEvents.js";

let rzp;
let app;
let server;
let sent; // emails the outbox "sent"
let runOutbox;
beforeAll(async () => {
  await startDb();
  rzp = createRazorpayMock();
  const payments = createPaymentsService({ razorpay: rzp.client, env });
  app = buildApp({ razorpay: rzp.client, payments });
  server = app.listen(0);
  const mailer = { send: async (mail) => (sent.push(mail), {}), close() {} };
  const { handlers, onFailed } = createOutboxHandlers({
    razorpay: rzp.client,
    mailer,
    env,
    payments,
  });
  runOutbox = () => runOutboxOnce({ handlers, onFailed });
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await stopDb();
});
beforeEach(async () => {
  await clearDb();
  rzp.reset();
  sent = [];
});

let emitted;
const onBus = (name) => (payload) => emitted.push({ name, ...payload });
const listeners = {
  "seats:update": onBus("seats:update"),
  "order:updated": onBus("order:updated"),
};
beforeEach(() => {
  emitted = [];
  for (const [name, fn] of Object.entries(listeners)) seatEvents.on(name, fn);
});
afterEach(() => {
  for (const [name, fn] of Object.entries(listeners)) seatEvents.off(name, fn);
  vi.restoreAllMocks();
});

const api = (method, path, headers) => request(server)[method](`/api/v1${path}`).set(headers);
const hold = (buyer, eventId, seatIds) =>
  api("post", `/events/${eventId}/holds`, buyer.headers).send({ seatIds });
const checkout = (buyer, orderId) => api("post", `/orders/${orderId}/checkout`, buyer.headers);
const confirm = (buyer, orderId, body) =>
  api("post", `/orders/${orderId}/payment`, buyer.headers).send(body);
const deliver = ({ body, headers }) =>
  request(server).post("/api/v1/webhooks/razorpay").set(headers).send(body);
const orderDoc = (id) => Order.findById(id).lean();
const liveTickets = (filter) => Ticket.countDocuments({ isLive: true, ...filter });

/** A buyer holding `n` seats of a fresh event. */
async function held(n = 2, event) {
  const ev = event ?? (await createPublishedEvent(app));
  const buyer = await userWithAuth("buyer");
  const res = await hold(buyer, ev.eventId, ev.seatIds.slice(0, n));
  expect(res.status).toBe(201);
  return { ...ev, buyer, order: res.body.order };
}
/** ...who has opened Razorpay checkout. */
async function checkedOut(n = 2, event) {
  const h = await held(n, event);
  const res = await checkout(h.buyer, h.order._id);
  expect(res.status).toBe(200);
  return { ...h, order: res.body.order, checkout: res.body.checkout };
}
/** Ends a hold right now (as if its time ran out) and lets the sweeper expire it. */
async function expire(orderId) {
  const past = new Date(Date.now() - 1000);
  await Order.updateOne({ _id: orderId }, { holdExpiresAt: past });
  await SeatHold.updateMany({ orderId }, { expiresAt: past });
  await sweepExpiredHolds();
  expect((await orderDoc(orderId)).status).toBe("EXPIRED");
}

describe("checkout", () => {
  it("creates a Razorpay order for the server's total and extends the hold once", async () => {
    const h = await held(2);
    const res = await checkout(h.buyer, h.order._id);
    expect(res.status).toBe(200);
    const { checkout: c, order } = res.body;

    expect(c).toMatchObject({
      keyId: RZP.keyId,
      amountCents: h.order.totalCents,
      currency: "INR",
      prefill: { email: h.buyer.user.email },
    });
    expect(c.providerOrderId).toMatch(/^order_/);
    const create = rzp.calls.find((x) => x.method === "POST" && x.path === "/orders");
    expect(create.body).toMatchObject({
      amount: h.order.totalCents,
      currency: "INR",
      receipt: h.order._id,
    });

    expect(order.status).toBe("PAYMENT_IN_PROGRESS");
    const deadline = Date.parse(order.holdExpiresAt);
    expect(Math.abs(deadline - (Date.now() + env.PAYMENT_WINDOW_SECONDS * 1000))).toBeLessThan(
      5000,
    );
    const holds = await SeatHold.find({ orderId: h.order._id }).lean();
    expect(holds.map((x) => x.expiresAt.getTime())).toEqual([deadline, deadline]);

    // Again (refresh, second tab): same Razorpay order, no second extension, no new API call.
    const again = await checkout(h.buyer, h.order._id);
    expect(again.body.checkout.providerOrderId).toBe(c.providerOrderId);
    expect(again.body.order.holdExpiresAt).toBe(order.holdExpiresAt);
    expect(rzp.calls.filter((x) => x.path === "/orders")).toHaveLength(1);
  });

  it("parallel checkouts (a double click) all get the one Razorpay order that was saved", async () => {
    const h = await held(1);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => checkout(h.buyer, h.order._id)),
    );
    const ids = new Set(results.map((r) => r.body.checkout.providerOrderId));
    expect(ids.size).toBe(1);
    expect((await orderDoc(h.order._id)).providerOrderId).toBe([...ids][0]);
  });

  it("only the owner, only while the hold lasts, only for buyers", async () => {
    const h = await held(1);
    const other = await userWithAuth("buyer");
    expect((await checkout(other, h.order._id)).status).toBe(404);
    const org = await userWithAuth("organizer");
    expect((await checkout(org, h.order._id)).status).toBe(403);

    await Order.updateOne({ _id: h.order._id }, { holdExpiresAt: new Date(Date.now() - 1000) });
    const late = await checkout(h.buyer, h.order._id);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("HOLD_EXPIRED");

    const released = await held(1);
    await api("delete", `/orders/${released.order._id}/hold`, released.buyer.headers);
    const res = await checkout(released.buyer, released.order._id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_PAYABLE");
    expect(rzp.calls.filter((x) => x.path === "/orders")).toHaveLength(0);
  });

  it("refuses orders under ₹1 (Razorpay's minimum)", async () => {
    const h = await held(1);
    await Order.updateOne({ _id: h.order._id }, { totalCents: 50 });
    const res = await checkout(h.buyer, h.order._id);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("AMOUNT_TOO_SMALL");
  });

  it("a Razorpay outage is a 502 and the seats stay on hold", async () => {
    const h = await held(1);
    rzp.failNext("POST", /^\/orders$/, { status: 503 });
    const res = await checkout(h.buyer, h.order._id);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("PAYMENT_PROVIDER_ERROR");
    expect((await orderDoc(h.order._id)).status).toBe("PENDING");
    expect((await checkout(h.buyer, h.order._id)).status).toBe(200); // try again: works
  });

  it("an open checkout whose window has ended cannot be reopened", async () => {
    const c = await checkedOut(1);
    await Order.updateOne({ _id: c.order._id }, { holdExpiresAt: new Date(Date.now() - 1000) });
    const res = await checkout(c.buyer, c.order._id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("HOLD_EXPIRED");
  });

  it("the buyer may still release the seats after opening checkout", async () => {
    const c = await checkedOut(1);
    const res = await api("delete", `/orders/${c.order._id}/hold`, c.buyer.headers);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("CANCELLED");
    expect(await SeatHold.countDocuments({ orderId: c.order._id })).toBe(0);
  });
});

describe("Checkout callback: signature verified on the server", () => {
  it("a valid signature for a captured payment issues one ticket per seat", async () => {
    const c = await checkedOut(2);
    const payment = rzp.pay(c.checkout.providerOrderId);
    emitted = []; // only what the payment broadcasts
    const res = await confirm(c.buyer, c.order._id, rzp.checkoutResponse(payment));

    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("PAID");
    expect(res.body.order.status).toBe("PAID");
    expect(res.body.order.payment).toMatchObject({
      providerPaymentId: payment.id,
      amountCents: c.order.totalCents,
    });
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);
    expect(await SeatHold.countDocuments({ orderId: c.order._id })).toBe(0);
    // The server asked Razorpay for the payment instead of trusting the browser.
    expect(rzp.calls).toContainEqual(
      expect.objectContaining({ method: "GET", path: `/payments/${payment.id}` }),
    );

    const seats = (await request(server).get(`/api/v1/events/${c.eventId}/seats`)).body.seats;
    const sold = seats.filter((s) => s.status === "sold").map((s) => s.seatId);
    expect(sold.sort()).toEqual(c.seatIds.slice(0, 2).sort());
    expect(emitted).toContainEqual(
      expect.objectContaining({ name: "seats:update", eventId: c.eventId }),
    );
    expect(emitted.find((e) => e.name === "seats:update").changes[0].status).toBe("sold");
    expect(emitted).toContainEqual({
      name: "order:updated",
      userId: String(c.buyer.user._id),
      orderId: c.order._id,
      status: "PAID",
    });
    expect(await OutboxJob.countDocuments({ type: "email", "payload.kind": "tickets" })).toBe(1);
  });

  it("a forged or mismatched signature is refused and changes nothing", async () => {
    const c = await checkedOut(1);
    const payment = rzp.pay(c.checkout.providerOrderId);
    const forged = rzp.checkoutResponse(payment, "not-the-key-secret");
    const bad = await confirm(c.buyer, c.order._id, forged);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_SIGNATURE");

    const other = await checkedOut(1);
    const otherPayment = rzp.pay(other.checkout.providerOrderId);
    // A genuine signature, but for someone else's order.
    const wrong = await confirm(c.buyer, c.order._id, rzp.checkoutResponse(otherPayment));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe("PAYMENT_MISMATCH");

    const malformed = await confirm(c.buyer, c.order._id, { razorpay_order_id: { $ne: "" } });
    expect(malformed.status).toBe(400);

    expect((await orderDoc(c.order._id)).status).toBe("PAYMENT_IN_PROGRESS");
    expect(await liveTickets({ orderId: c.order._id })).toBe(0);
  });

  it.each(["failed", "created", "refunded"])(
    "a valid signature is not enough: a payment Razorpay reports as %s is refused",
    async (status) => {
      const c = await checkedOut(1);
      const payment = rzp.pay(c.checkout.providerOrderId, { status });
      const res = await confirm(c.buyer, c.order._id, rzp.checkoutResponse(payment));
      expect(res.status).toBe(402);
      expect(res.body.error.code).toBe("PAYMENT_NOT_COMPLETED");
      expect((await orderDoc(c.order._id)).status).toBe("PAYMENT_IN_PROGRESS");
      expect(await Ticket.countDocuments({ orderId: c.order._id })).toBe(0);
      expect(rzp.calls.some((x) => x.path.endsWith("/capture"))).toBe(false);
    },
  );

  it("an authorized payment (automatic capture off) is captured through the API first", async () => {
    const c = await checkedOut(1);
    const payment = rzp.pay(c.checkout.providerOrderId, { status: "authorized" });
    const res = await confirm(c.buyer, c.order._id, rzp.checkoutResponse(payment));
    expect(res.body.order.status).toBe("PAID");
    const captureCall = rzp.calls.find((x) => x.path === `/payments/${payment.id}/capture`);
    expect(captureCall.body).toEqual({ amount: c.order.totalCents, currency: "INR" });
  });

  it("confirming twice is harmless: same tickets", async () => {
    const c = await checkedOut(2);
    const body = rzp.checkoutResponse(rzp.pay(c.checkout.providerOrderId));
    await confirm(c.buyer, c.order._id, body);
    const again = await confirm(c.buyer, c.order._id, body);
    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe("ALREADY_PAID");
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);
  });

  it("other users cannot confirm someone else's order", async () => {
    const c = await checkedOut(1);
    const body = rzp.checkoutResponse(rzp.pay(c.checkout.providerOrderId));
    const intruder = await userWithAuth("buyer");
    expect((await confirm(intruder, c.order._id, body)).status).toBe(404);
  });
});

describe("webhooks", () => {
  it("rejects a bad signature with 400 and records nothing", async () => {
    const c = await checkedOut(1);
    const delivery = rzp.webhook("payment.captured", {
      payment: rzp.pay(c.checkout.providerOrderId),
      secret: "wrong-secret",
    });
    const res = await deliver(delivery);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_SIGNATURE");
    // Tampering with a correctly signed body also fails.
    const genuine = rzp.webhook("payment.captured", {
      payment: rzp.payments.values().next().value,
    });
    const tampered = { ...genuine, body: genuine.body.replace('"captured"', '"captured" ') };
    expect((await deliver(tampered)).status).toBe(400);
    expect(await WebhookEvent.countDocuments()).toBe(0);
    expect((await orderDoc(c.order._id)).status).toBe("PAYMENT_IN_PROGRESS");
  });

  it("payment.captured marks the order PAID and keeps a summary without personal data", async () => {
    const c = await checkedOut(2);
    const payment = rzp.pay(c.checkout.providerOrderId);
    const delivery = rzp.webhook("payment.captured", { payment });
    const res = await deliver(delivery);
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("PAID");
    expect((await orderDoc(c.order._id)).status).toBe("PAID");
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);

    const row = await WebhookEvent.findOne({ providerEventId: delivery.eventId }).lean();
    expect(row).toMatchObject({
      event: "payment.captured",
      providerPaymentId: payment.id,
      providerOrderId: c.checkout.providerOrderId,
      amountCents: c.order.totalCents,
      outcome: "PAID",
    });
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(payment.email);
    expect(stored).not.toContain(payment.contact);
  });

  it("every delivery we record keeps only the summary fields, never the payload", async () => {
    const c = await checkedOut(1);
    // A card payment as Razorpay sends it: the buyer's email, phone, UPI id and card details.
    const payment = Object.assign(rzp.pay(c.checkout.providerOrderId), {
      method: "card",
      card: {
        id: "card_mockCardHolder1",
        entity: "card",
        name: "Asha Cardholder",
        last4: "4366",
        network: "Visa",
        type: "credit",
        issuer: "HDFC",
      },
    });
    const other = await checkedOut(1);
    const failed = rzp.pay(other.checkout.providerOrderId, { status: "failed" });
    const stranger = { ...payment, id: "pay_stranger0002", order_id: "order_notours0002" };
    const refund = {
      id: "rfnd_summary000001",
      entity: "refund",
      amount: payment.amount,
      payment_id: payment.id,
      status: "processed",
    };

    const personalData = [
      payment.email,
      payment.contact,
      payment.vpa,
      payment.card.name,
      payment.card.id,
    ];
    const deliveries = [
      rzp.webhook("payment.captured", { payment }), // applied
      rzp.webhook("order.paid", { payment }), // already applied
      rzp.webhook("payment.failed", { payment: failed }), // nothing to do
      rzp.webhook("payment.captured", { payment: stranger }), // not one of our orders
      rzp.webhook("refund.processed", { refund, payment }), // a refund we never asked for
    ];
    // The payloads really do carry it (so the checks below are not passing vacuously).
    for (const personal of personalData) expect(deliveries[0].body).toContain(personal);

    const outcomes = [];
    for (const delivery of deliveries) outcomes.push((await deliver(delivery)).body.outcome);
    expect(outcomes).toEqual(["PAID", "ALREADY_PAID", "IGNORED", "UNKNOWN_ORDER", "UNKNOWN_ORDER"]);

    const summaryFields = [
      ...["providerEventId", "event", "providerOrderId", "providerPaymentId", "providerRefundId"],
      ...["amountCents", "outcome", "processedAt"],
      ...["_id", "createdAt", "updatedAt", "__v"],
    ];
    const rows = await WebhookEvent.find().lean();
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(Object.keys(row).filter((key) => !summaryFields.includes(key))).toEqual([]);
    }
    // Nor does the payloads' personal data reach anything else we write when a payment arrives.
    const written = JSON.stringify([
      rows,
      await Order.find().lean(),
      await OutboxJob.find().lean(),
    ]);
    for (const personal of personalData) {
      expect(written).not.toContain(personal);
    }
  });

  it("the same webhook delivered 5 times at once creates one set of tickets", async () => {
    const c = await checkedOut(2);
    const delivery = rzp.webhook("payment.captured", {
      payment: rzp.pay(c.checkout.providerOrderId),
    });
    const results = await Promise.all(Array.from({ length: 5 }, () => deliver(delivery)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.body.outcome === "PAID")).toHaveLength(1);
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);
    expect(await WebhookEvent.countDocuments({ providerEventId: delivery.eventId })).toBe(1);
    expect(await OutboxJob.countDocuments({ type: "email" })).toBe(1);
  });

  it("callback, payment.captured and order.paid for one payment, all at once: one set", async () => {
    const c = await checkedOut(2);
    const payment = rzp.pay(c.checkout.providerOrderId);
    const results = await Promise.all([
      confirm(c.buyer, c.order._id, rzp.checkoutResponse(payment)),
      deliver(rzp.webhook("payment.captured", { payment })),
      deliver(rzp.webhook("order.paid", { payment })),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.filter((r) => r.body.outcome === "PAID")).toHaveLength(1);
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);
    expect(await WebhookEvent.countDocuments()).toBe(2); // two different deliveries, both recorded
  });

  it("a delivery whose processing failed is not recorded, so Razorpay's retry applies it", async () => {
    const c = await checkedOut(1);
    const delivery = rzp.webhook("payment.captured", {
      payment: rzp.pay(c.checkout.providerOrderId),
    });
    vi.spyOn(Ticket, "insertMany").mockRejectedValueOnce(new Error("disk full"));
    const first = await deliver(delivery);
    expect(first.status).toBe(500); // Razorpay treats non-2xx as "retry later"
    expect(await WebhookEvent.countDocuments()).toBe(0); // rolled back with the transaction
    expect((await orderDoc(c.order._id)).status).toBe("PAYMENT_IN_PROGRESS");

    const retry = await deliver(delivery);
    expect(retry.body.outcome).toBe("PAID");
    expect(await liveTickets({ orderId: c.order._id })).toBe(1);
  });

  it("acknowledges events it does not act on, and payments for unknown orders", async () => {
    const c = await checkedOut(1);
    const failed = rzp.pay(c.checkout.providerOrderId, { status: "failed" });
    const r1 = await deliver(rzp.webhook("payment.failed", { payment: failed }));
    expect(r1.body.outcome).toBe("IGNORED");
    expect((await orderDoc(c.order._id)).status).toBe("PAYMENT_IN_PROGRESS"); // buyer may retry

    const stranger = { ...failed, id: "pay_stranger0001", order_id: "order_notours0001" };
    stranger.status = "captured";
    const r2 = await deliver(rzp.webhook("payment.captured", { payment: stranger }));
    expect(r2.status).toBe(200);
    expect(r2.body.outcome).toBe("UNKNOWN_ORDER");
    expect(await WebhookEvent.countDocuments()).toBe(2);
  });

  it("requires the event id header (the idempotency key)", async () => {
    const c = await checkedOut(1);
    const delivery = rzp.webhook("payment.captured", {
      payment: rzp.pay(c.checkout.providerOrderId),
    });
    delete delivery.headers["X-Razorpay-Event-Id"];
    expect((await deliver(delivery)).status).toBe(400);
  });
});

describe("one set of tickets per order, whether the callback or a webhook confirms it", () => {
  const ticketIds = async (orderId) =>
    (await Ticket.find({ orderId }).sort({ _id: 1 }).lean()).map((t) => String(t._id));
  const ticketEmails = () => OutboxJob.countDocuments({ type: "email", "payload.kind": "tickets" });

  it("callback first, webhooks later: they are recorded and change nothing", async () => {
    const c = await checkedOut(2);
    const payment = rzp.pay(c.checkout.providerOrderId);
    const paid = await confirm(c.buyer, c.order._id, rzp.checkoutResponse(payment));
    expect(paid.body.outcome).toBe("PAID");
    const issued = await ticketIds(c.order._id);
    expect(issued).toHaveLength(2);

    emitted = [];
    for (const event of ["payment.captured", "order.paid"]) {
      const delivery = rzp.webhook(event, { payment });
      const res = await deliver(delivery);
      expect(res.status).toBe(200);
      expect(res.body.outcome).toBe("ALREADY_PAID");
      const row = await WebhookEvent.findOne({ providerEventId: delivery.eventId }).lean();
      expect(row.outcome).toBe("ALREADY_PAID");
    }
    expect(await ticketIds(c.order._id)).toEqual(issued); // the same tickets, no new ones
    expect(await ticketEmails()).toBe(1);
    expect(emitted).toEqual([]); // nothing announced twice
  });

  it("webhook first, callback later: the buyer's page still gets the paid order", async () => {
    const c = await checkedOut(2);
    const payment = rzp.pay(c.checkout.providerOrderId);
    expect((await deliver(rzp.webhook("payment.captured", { payment }))).body.outcome).toBe("PAID");
    const issued = await ticketIds(c.order._id);

    const res = await confirm(c.buyer, c.order._id, rzp.checkoutResponse(payment));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("ALREADY_PAID");
    expect(res.body.order.status).toBe("PAID");
    expect(await ticketIds(c.order._id)).toEqual(issued);
    expect(await ticketEmails()).toBe(1);
  });

  it("a second, different payment for a paid order is refunded, never ticketed", async () => {
    const c = await checkedOut(2);
    const first = rzp.pay(c.checkout.providerOrderId);
    await confirm(c.buyer, c.order._id, rzp.checkoutResponse(first));
    const issued = await ticketIds(c.order._id);

    // More money on the same Razorpay order (a late UPI payment after the buyer retried, say): one
    // payment confirmed by two webhooks, another by the Checkout callback.
    const second = rzp.pay(c.checkout.providerOrderId);
    const third = rzp.pay(c.checkout.providerOrderId);
    const results = [
      await deliver(rzp.webhook("payment.captured", { payment: second })),
      await deliver(rzp.webhook("order.paid", { payment: second })),
      await confirm(c.buyer, c.order._id, rzp.checkoutResponse(third)),
    ];
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.map((r) => r.body.outcome)).toEqual(Array(3).fill("DUPLICATE_PAYMENT_REFUNDED"));
    expect(results[2].body.order.status).toBe("PAID");

    const order = await orderDoc(c.order._id);
    expect(order.status).toBe("PAID");
    expect(order.payment.providerPaymentId).toBe(first.id);
    expect(await ticketIds(c.order._id)).toEqual(issued);
    expect(await ticketEmails()).toBe(1);

    await runOutbox(); // the tickets email, and one refund per extra payment
    expect(rzp.refunds.get(first.id)).toBeUndefined();
    expect(rzp.refunds.get(second.id)).toHaveLength(1); // two webhooks, still one refund
    expect(rzp.refunds.get(third.id)).toHaveLength(1);
    expect(rzp.refunds.get(second.id)[0].amount).toBe(second.amount);
  });

  it("two payments confirmed by callback and webhooks all at once: one set, the other refunded", async () => {
    const c = await checkedOut(2);
    const a = rzp.pay(c.checkout.providerOrderId);
    const b = rzp.pay(c.checkout.providerOrderId);
    const results = await Promise.all([
      confirm(c.buyer, c.order._id, rzp.checkoutResponse(a)),
      deliver(rzp.webhook("payment.captured", { payment: a })),
      confirm(c.buyer, c.order._id, rzp.checkoutResponse(b)),
      deliver(rzp.webhook("payment.captured", { payment: b })),
      deliver(rzp.webhook("order.paid", { payment: b })),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.body.outcome === "PAID")).toHaveLength(1);
    expect(await Ticket.countDocuments({ orderId: c.order._id })).toBe(2);
    expect(await ticketEmails()).toBe(1);

    const kept = (await orderDoc(c.order._id)).payment.providerPaymentId;
    const extra = kept === a.id ? b : a;
    await runOutbox();
    expect(rzp.refunds.get(kept)).toBeUndefined();
    expect(rzp.refunds.get(extra.id)).toHaveLength(1);
  });
});

describe("expiry vs payment", () => {
  it("a checked-out order expires at the end of its payment window, not before", async () => {
    const c = await checkedOut(1);
    const at = (s) => new Date(Date.now() + s * 1000);
    expect(await sweepExpiredHolds({ now: at(310) })).toBe(0); // past the 5-minute hold
    expect(await sweepExpiredHolds({ now: at(env.PAYMENT_WINDOW_SECONDS + 5) })).toBe(1);
    expect((await orderDoc(c.order._id)).status).toBe("EXPIRED");
  });

  it("late payment, seats still free: re-acquires them and issues tickets", async () => {
    const c = await checkedOut(2);
    await expire(c.order._id);
    emitted = [];
    const payment = rzp.pay(c.checkout.providerOrderId);
    const res = await deliver(rzp.webhook("payment.captured", { payment }));
    expect(res.body.outcome).toBe("PAID");
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);
    expect(await SeatHold.countDocuments()).toBe(0); // the re-acquire holds are not left behind
    expect(emitted.find((e) => e.name === "seats:update").changes[0].status).toBe("sold");
  });

  it("late payment, a seat now held by another buyer: refund, and they keep their hold", async () => {
    const a = await checkedOut(2);
    await expire(a.order._id);
    const b = await held(1, a); // B holds A's first seat
    const payment = rzp.pay(a.checkout.providerOrderId);
    const res = await deliver(rzp.webhook("payment.captured", { payment }));

    expect(res.body.outcome).toBe("REFUNDED");
    const order = await orderDoc(a.order._id);
    expect(order.status).toBe("REFUNDED");
    expect(order.refund).toMatchObject({
      reason: "SEATS_TAKEN",
      status: "PENDING",
      providerPaymentId: payment.id,
      amountCents: a.order.totalCents,
    });
    expect(await liveTickets({ orderId: a.order._id })).toBe(0);
    expect(await SeatHold.countDocuments({ orderId: b.order._id })).toBe(1);
    expect((await orderDoc(b.order._id)).status).toBe("PENDING");

    // The outbox carries out the refund through Razorpay and emails the buyer.
    expect(await runOutbox()).toBe(2);
    const refundCall = rzp.calls.find((x) => x.path === `/payments/${payment.id}/refund`);
    expect(refundCall.body).toMatchObject({ amount: a.order.totalCents, speed: "normal" });
    const after = await orderDoc(a.order._id);
    expect(after.refund.status).toBe("SUCCEEDED");
    expect(after.refund.providerRefundId).toMatch(/^rfnd_/);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(a.buyer.user.email);
    expect(sent[0].subject).toMatch(/Refund/);
    expect(sent[0].text).toMatch(/booked by someone else/);
    expect(await runOutbox()).toBe(0); // nothing left; no second refund
    expect(rzp.refunds.get(payment.id)).toHaveLength(1);
  });

  it("late payment, a seat sold meanwhile: refund", async () => {
    const a = await checkedOut(1);
    await expire(a.order._id);
    const b = await checkedOut(1, a);
    await confirm(b.buyer, b.order._id, rzp.checkoutResponse(rzp.pay(b.checkout.providerOrderId)));
    const res = await deliver(
      rzp.webhook("payment.captured", { payment: rzp.pay(a.checkout.providerOrderId) }),
    );
    expect(res.body.outcome).toBe("REFUNDED");
    expect(await liveTickets({ seatId: a.seatIds[0] })).toBe(1);
  });

  it("two late payments race for one free seat: exactly one ticket, the other refunded", async () => {
    const event = await createPublishedEvent(app);
    const a = await checkedOut(1, event);
    await expire(a.order._id);
    const b = await checkedOut(1, event); // same seat, after A's hold ended
    await expire(b.order._id);

    const [ra, rb] = await Promise.all([
      deliver(rzp.webhook("payment.captured", { payment: rzp.pay(a.checkout.providerOrderId) })),
      deliver(rzp.webhook("payment.captured", { payment: rzp.pay(b.checkout.providerOrderId) })),
    ]);
    expect([ra.body.outcome, rb.body.outcome].sort()).toEqual(["PAID", "REFUNDED"]);
    expect(await liveTickets({ seatId: event.seatIds[0] })).toBe(1);
  });

  it("final guard: if the hold layer lost track of a sale, the ticket index forces a refund", async () => {
    const c = await checkedOut(2);
    // Simulate a hold layer that missed a sale (the spec's "Redis loses data"): a live ticket for
    // one of the seats this order still "holds".
    await Ticket.create({
      orderId: c.order._id, // any order; what matters is the live ticket on the seat
      eventId: c.eventId,
      seatId: c.seatIds[1],
      userId: (await userWithAuth("buyer")).user._id,
    });
    const res = await deliver(
      rzp.webhook("payment.captured", { payment: rzp.pay(c.checkout.providerOrderId) }),
    );
    expect(res.body.outcome).toBe("REFUNDED");
    expect((await orderDoc(c.order._id)).refund.reason).toBe("SEATS_TAKEN");
    expect(await liveTickets({ seatId: c.seatIds[1] })).toBe(1); // still only the other one
    expect(await liveTickets({ seatId: c.seatIds[0] })).toBe(0); // nothing half-issued
    // Its other seat is free again and viewers are told.
    expect(emitted).toContainEqual(
      expect.objectContaining({
        name: "seats:update",
        changes: [{ seatId: c.seatIds[0], status: "available" }],
      }),
    );
  });

  it("a payment for the wrong amount is refunded, not honoured", async () => {
    const c = await checkedOut(1);
    const payment = rzp.pay(c.checkout.providerOrderId, { amount: c.order.totalCents - 100 });
    const res = await deliver(rzp.webhook("payment.captured", { payment }));
    expect(res.body.outcome).toBe("REFUNDED");
    expect((await orderDoc(c.order._id)).refund.reason).toBe("AMOUNT_MISMATCH");
  });

  it("released during checkout and then paid anyway: the seats are re-acquired", async () => {
    const c = await checkedOut(1);
    await api("delete", `/orders/${c.order._id}/hold`, c.buyer.headers);
    const res = await confirm(
      c.buyer,
      c.order._id,
      rzp.checkoutResponse(rzp.pay(c.checkout.providerOrderId)),
    );
    expect(res.body.order.status).toBe("PAID");
  });
});

describe("reconcile: payments we never heard about", () => {
  /** The checkout's reconcile job is scheduled for after the payment window; make it due now. */
  const reconcileDue = () =>
    OutboxJob.updateMany({ type: "reconcile" }, { nextAttemptAt: new Date() });
  const orderPaymentsCalls = () =>
    rzp.calls.filter((x) => /^\/orders\/[^/]+\/payments$/.test(x.path));

  it("opening checkout schedules one reconcile, after the payment window plus a grace period", async () => {
    const c = await checkedOut(1);
    await checkout(c.buyer, c.order._id); // reopened: still one job
    const jobs = await OutboxJob.find({ type: "reconcile" }).lean();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toEqual({ providerOrderId: c.checkout.providerOrderId });
    expect(jobs[0].nextAttemptAt.getTime()).toBe(
      Date.parse(c.order.holdExpiresAt) + RECONCILE_GRACE_MS,
    );
  });

  it("paid, but the callback was lost and no webhook came: the tickets are issued anyway", async () => {
    const c = await checkedOut(2);
    rzp.pay(c.checkout.providerOrderId); // the buyer paid, then closed the tab at once
    await expire(c.order._id);
    await reconcileDue();
    expect(await runOutbox()).toBe(2); // the reconcile, then the tickets email it queued
    expect((await orderDoc(c.order._id)).status).toBe("PAID");
    expect(await liveTickets({ orderId: c.order._id })).toBe(2);
    expect(sent[0].subject).toMatch(/Your tickets/);
  });

  it("and if the seats were taken meanwhile, the money goes back", async () => {
    const a = await checkedOut(1);
    rzp.pay(a.checkout.providerOrderId);
    await expire(a.order._id);
    await held(1, a); // someone else holds the seat now
    await reconcileDue();
    await runOutbox();
    expect((await orderDoc(a.order._id)).refund).toMatchObject({
      reason: "SEATS_TAKEN",
      status: "SUCCEEDED",
    });
  });

  it("a payment still in progress at the bank is checked again later", async () => {
    const c = await checkedOut(1);
    const payment = rzp.pay(c.checkout.providerOrderId, { status: "created" });
    await expire(c.order._id);
    await reconcileDue();
    await runOutbox();
    const job = await OutboxJob.findOne({ type: "reconcile" }).lean();
    expect(job).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(job.lastError).toMatch(/still in progress/);

    payment.status = "captured"; // the bank finishes
    await reconcileDue();
    await runOutbox();
    expect((await orderDoc(c.order._id)).status).toBe("PAID");
  });

  it("costs nothing when the order already settled normally (no Razorpay call)", async () => {
    const c = await checkedOut(1);
    const body = rzp.checkoutResponse(rzp.pay(c.checkout.providerOrderId));
    await confirm(c.buyer, c.order._id, body);
    rzp.reset();
    await reconcileDue();
    await runOutbox();
    expect(orderPaymentsCalls()).toHaveLength(0);
    expect((await OutboxJob.findOne({ type: "reconcile" }).lean()).status).toBe("DONE");
  });

  it("nobody paid: the order simply stays expired", async () => {
    const c = await checkedOut(1);
    await expire(c.order._id);
    await reconcileDue();
    await runOutbox();
    expect(orderPaymentsCalls()).toHaveLength(1);
    expect((await orderDoc(c.order._id)).status).toBe("EXPIRED");
    expect(await OutboxJob.countDocuments({ type: "refund" })).toBe(0);
  });
});

describe("refund webhooks", () => {
  async function refundedOrder() {
    const a = await checkedOut(1);
    await expire(a.order._id);
    await held(1, a);
    const payment = rzp.pay(a.checkout.providerOrderId);
    await deliver(rzp.webhook("payment.captured", { payment }));
    return { orderId: a.order._id, payment };
  }
  const refundEntity = (payment) => ({
    id: "rfnd_hook000000001",
    entity: "refund",
    amount: payment.amount,
    payment_id: payment.id,
    status: "processed",
  });

  it("refund.processed marks the refund SUCCEEDED; a later refund.failed cannot undo it", async () => {
    const { orderId, payment } = await refundedOrder();
    const processed = rzp.webhook("refund.processed", { refund: refundEntity(payment), payment });
    expect((await deliver(processed)).body.outcome).toBe("REFUND_PROCESSED");
    expect((await orderDoc(orderId)).refund).toMatchObject({
      status: "SUCCEEDED",
      providerRefundId: "rfnd_hook000000001",
    });
    const failed = rzp.webhook("refund.failed", { refund: refundEntity(payment), payment });
    await deliver(failed);
    expect((await orderDoc(orderId)).refund.status).toBe("SUCCEEDED");
  });

  it("a refund Razorpay is still processing is PROCESSING until refund.processed arrives", async () => {
    const { orderId, payment } = await refundedOrder();
    expect((await orderDoc(orderId)).refund.status).toBe("PENDING");
    rzp.setRefundStatus("pending");
    await runOutbox();
    const processing = (await orderDoc(orderId)).refund;
    expect(processing.status).toBe("PROCESSING");
    expect(processing.providerRefundId).toMatch(/^rfnd_/);
    const done = rzp.webhook("refund.processed", {
      refund: { ...refundEntity(payment), id: processing.providerRefundId },
      payment,
    });
    expect((await deliver(done)).body.outcome).toBe("REFUND_PROCESSED");
    expect((await orderDoc(orderId)).refund).toMatchObject({ status: "SUCCEEDED" });
    expect(rzp.refunds.get(payment.id)).toHaveLength(1);
  });

  it("refund.failed marks a pending refund FAILED", async () => {
    const { orderId, payment } = await refundedOrder();
    const failed = rzp.webhook("refund.failed", { refund: refundEntity(payment), payment });
    expect((await deliver(failed)).body.outcome).toBe("REFUND_FAILED");
    expect((await orderDoc(orderId)).refund.status).toBe("FAILED");
  });
});
