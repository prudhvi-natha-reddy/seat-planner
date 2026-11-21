import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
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
import { createRazorpayMock } from "./razorpayMock.js";
import { createPaymentsService } from "../src/modules/payments/payments.service.js";
import { Order } from "../src/modules/orders/order.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { OutboxJob } from "../src/modules/outbox/outboxJob.model.js";
import { PurchaseCount } from "../src/modules/purchases/purchaseCount.model.js";
import { sweepExpiredHolds } from "../src/modules/holds/holds.service.js";

let rzp;
let server;
beforeAll(async () => {
  await startDb();
  rzp = createRazorpayMock();
  const app = buildApp({
    razorpay: rzp.client,
    payments: createPaymentsService({ razorpay: rzp.client, env }),
  });
  server = app.listen(0);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await stopDb();
});
beforeEach(async () => {
  await clearDb();
  rzp.reset();
});

const api = (method, path, headers) => request(server)[method](`/api/v1${path}`).set(headers);
const hold = (buyer, eventId, seatIds) =>
  api("post", `/events/${eventId}/holds`, buyer.headers).send({ seatIds });
const checkout = async (buyer, orderId) =>
  (await api("post", `/orders/${orderId}/checkout`, buyer.headers)).body.checkout;
const deliver = ({ body, headers }) =>
  request(server).post("/api/v1/webhooks/razorpay").set(headers).send(body);
const payByWebhook = (providerOrderId) =>
  deliver(rzp.webhook("payment.captured", { payment: rzp.pay(providerOrderId) }));
const liveFor = (eventId, buyer) =>
  Ticket.countDocuments({ eventId, userId: buyer.user._id, isLive: true });
const counterFor = async (eventId, buyer) =>
  (await PurchaseCount.findOne({ eventId, userId: buyer.user._id }).lean())?.tickets;

async function expire(orderId) {
  const past = new Date(Date.now() - 1000);
  await Order.updateOne({ _id: orderId }, { holdExpiresAt: past });
  await SeatHold.updateMany({ orderId }, { expiresAt: past });
  await sweepExpiredHolds();
}

/** A buyer with a held, checked-out order; returns the Razorpay order id to pay. */
async function checkedOut(buyer, eventId, seatIds) {
  const res = await hold(buyer, eventId, seatIds);
  expect(res.status).toBe(201);
  const c = await checkout(buyer, res.body.order._id);
  return { orderId: res.body.order._id, providerOrderId: c.providerOrderId };
}

describe("purchase limit per buyer per event", () => {
  it("organizers set it (1-20, default 6)", async () => {
    const org = await userWithAuth("organizer");
    const base = {
      title: "Show",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * 86_400_000),
      salesOpenAt: new Date(Date.now() - 86_400_000),
      salesCloseAt: new Date(Date.now() + 29 * 86_400_000),
    };
    const created = await api("post", "/events", org.headers).send(base);
    expect(created.body.event.maxTicketsPerBuyer).toBe(6);
    for (const bad of [0, 21, 2.5, "4"]) {
      expect(
        (await api("post", "/events", org.headers).send({ ...base, maxTicketsPerBuyer: bad }))
          .status,
      ).toBe(400);
    }
    const patched = await api("patch", `/events/${created.body.event._id}`, org.headers).send({
      maxTicketsPerBuyer: 2,
    });
    expect(patched.body.event.maxTicketsPerBuyer).toBe(2);
  });

  it("a hold beyond the limit is refused with what is left", async () => {
    const ev = await createPublishedEvent(buildApp(), { maxTicketsPerBuyer: 3 });
    const buyer = await userWithAuth("buyer");
    const res = await hold(buyer, ev.eventId, ev.seatIds.slice(0, 4));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: "PURCHASE_LIMIT",
      limit: 3,
      owned: 0,
      remaining: 3,
    });
    expect(await SeatHold.countDocuments()).toBe(0);
    expect((await hold(buyer, ev.eventId, ev.seatIds.slice(0, 3))).status).toBe(201);
  });

  it("tickets already bought count towards it", async () => {
    const ev = await createPublishedEvent(buildApp(), { maxTicketsPerBuyer: 3 });
    const buyer = await userWithAuth("buyer");
    const first = await checkedOut(buyer, ev.eventId, ev.seatIds.slice(0, 2));
    expect((await payByWebhook(first.providerOrderId)).body.outcome).toBe("PAID");
    expect(await counterFor(ev.eventId, buyer)).toBe(2);

    const more = await hold(buyer, ev.eventId, ev.seatIds.slice(2, 4));
    expect(more.status).toBe(409);
    expect(more.body.error).toMatchObject({ code: "PURCHASE_LIMIT", owned: 2, remaining: 1 });
    expect((await hold(buyer, ev.eventId, ev.seatIds.slice(2, 3))).status).toBe(201);
    // Another buyer is not affected.
    expect(
      (await hold(await userWithAuth("buyer"), ev.eventId, ev.seatIds.slice(5, 8))).status,
    ).toBe(201);
  });

  it("a late payment that would exceed it is refunded, and the seats freed", async () => {
    const ev = await createPublishedEvent(buildApp(), { maxTicketsPerBuyer: 3 });
    const buyer = await userWithAuth("buyer");
    const a = await checkedOut(buyer, ev.eventId, ev.seatIds.slice(0, 3));
    await expire(a.orderId); // A ran out of time...
    const b = await checkedOut(buyer, ev.eventId, ev.seatIds.slice(3, 6)); // ...so they held others
    expect((await payByWebhook(b.providerOrderId)).body.outcome).toBe("PAID");

    const late = await payByWebhook(a.providerOrderId); // and then A's payment came through too
    expect(late.body.outcome).toBe("REFUNDED");
    const order = await Order.findById(a.orderId).lean();
    expect(order.refund).toMatchObject({ reason: "PURCHASE_LIMIT" });
    expect(await liveFor(ev.eventId, buyer)).toBe(3);
    expect(await counterFor(ev.eventId, buyer)).toBe(3);
    expect(await SeatHold.countDocuments({ orderId: a.orderId })).toBe(0); // re-acquired seats let go
    expect(await OutboxJob.countDocuments({ type: "refund", "payload.orderId": a.orderId })).toBe(
      1,
    );
  });

  it("two of a buyer's orders settling at the same moment cannot both pass it", async () => {
    for (let round = 0; round < 3; round++) {
      await clearDb();
      const ev = await createPublishedEvent(buildApp(), { maxTicketsPerBuyer: 4 });
      const buyer = await userWithAuth("buyer");
      const a = await checkedOut(buyer, ev.eventId, ev.seatIds.slice(0, 3));
      await expire(a.orderId);
      const b = await checkedOut(buyer, ev.eventId, ev.seatIds.slice(3, 6));
      // No purchase yet, so both transactions also race to create the counter.
      const results = await Promise.all([
        payByWebhook(a.providerOrderId),
        payByWebhook(b.providerOrderId),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results.map((r) => r.body.outcome).sort()).toEqual(["PAID", "REFUNDED"]);
      expect(await liveFor(ev.eventId, buyer)).toBe(3);
      expect(await counterFor(ev.eventId, buyer)).toBe(3);
      const refunded = await Order.findOne({ status: "REFUNDED" }).lean();
      expect(refunded.refund.reason).toBe("PURCHASE_LIMIT");
    }
  });

  it("the counter always equals the buyer's live tickets", async () => {
    const ev = await createPublishedEvent(buildApp(), { maxTicketsPerBuyer: 6 });
    const buyer = await userWithAuth("buyer");
    for (const seats of [ev.seatIds.slice(0, 2), ev.seatIds.slice(2, 3), ev.seatIds.slice(3, 6)]) {
      const o = await checkedOut(buyer, ev.eventId, seats);
      await payByWebhook(o.providerOrderId);
      expect(await counterFor(ev.eventId, buyer)).toBe(await liveFor(ev.eventId, buyer));
    }
    expect(await liveFor(ev.eventId, buyer)).toBe(6);
    expect((await hold(buyer, ev.eventId, ev.seatIds.slice(6, 7))).body.error.code).toBe(
      "PURCHASE_LIMIT",
    );
  });
});
