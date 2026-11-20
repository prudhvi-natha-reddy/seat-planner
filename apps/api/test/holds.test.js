import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { Order } from "../src/modules/orders/order.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { sweepExpiredHolds } from "../src/modules/holds/holds.service.js";
import { seatEvents } from "../src/lib/seatEvents.js";

let app;
let server; // one real HTTP server, so 100 parallel requests share it instead of spawning 100
beforeAll(async () => {
  await startDb();
  app = buildApp();
  server = app.listen(0);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await stopDb();
});
beforeEach(clearDb);

/** Records everything emitted on the seat event bus during a test. */
let emitted;
const record = (name) => (payload) => emitted.push({ name, ...payload });
const onUpdate = record("seats:update");
const onExpired = record("hold:expired");
beforeEach(() => {
  emitted = [];
  seatEvents.on("seats:update", onUpdate);
  seatEvents.on("hold:expired", onExpired);
});
afterEach(() => {
  seatEvents.off("seats:update", onUpdate);
  seatEvents.off("hold:expired", onExpired);
});

const hold = (headers, eventId, seatIds, key) => {
  const req = request(server).post(`/api/v1/events/${eventId}/holds`).set(headers);
  if (key) req.set("Idempotency-Key", key);
  return req.send({ seatIds });
};
const release = (headers, orderId) =>
  request(server).delete(`/api/v1/orders/${orderId}/hold`).set(headers);
const snapshot = async (eventId) =>
  new Map(
    (await request(server).get(`/api/v1/events/${eventId}/seats`)).body.seats.map((s) => [
      s.seatId,
      s.status,
    ]),
  );
const buyers = (n) => Promise.all(Array.from({ length: n }, () => userWithAuth("buyer")));
const countStatuses = (results) =>
  results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});

/** Pretend `orderId`'s hold ran out `msAgo` ago without waiting 5 minutes. */
async function expireNow(orderId, msAgo = 1000) {
  const past = new Date(Date.now() - msAgo);
  await Order.updateOne({ _id: orderId }, { holdExpiresAt: past });
  await SeatHold.updateMany({ orderId }, { expiresAt: past });
}

describe("concurrency: exactly one winner", () => {
  it("100 parallel holds for the same seat: exactly 1 succeeds, 99 get 409", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const people = await buyers(100);

    const results = await Promise.all(people.map((b) => hold(b.headers, eventId, [seatIds[0]])));

    expect(countStatuses(results)).toEqual({ 201: 1, 409: 99 });
    expect(
      results
        .filter((r) => r.status === 409)
        .every((r) => r.body.error.code === "SEATS_UNAVAILABLE"),
    ).toBe(true);
    expect(await SeatHold.countDocuments({ seatId: seatIds[0] })).toBe(1);
    expect(await Order.countDocuments({ eventId, "items.seatId": seatIds[0] })).toBe(1);
  });

  it("parallel overlapping multi-seat holds: all-or-nothing per request, no seat held twice", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const pool = seatIds.slice(0, 8);
    const people = await buyers(60);
    // Deterministic pseudo-random picks of 3 distinct seats, so failures are reproducible.
    let seed = 42;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const picks = people.map(() => {
      const chosen = new Set();
      while (chosen.size < 3) chosen.add(pool[Math.floor(rand() * pool.length)]);
      return [...chosen];
    });

    const results = await Promise.all(people.map((b, i) => hold(b.headers, eventId, picks[i])));

    const winners = results.filter((r) => r.status === 201);
    expect(winners.length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const heldSeats = winners.flatMap((w) => w.body.order.items.map((i) => i.seatId));
    expect(new Set(heldSeats).size).toBe(heldSeats.length); // no seat in two orders
    // Losers wrote nothing: hold documents and orders belong to winners only.
    expect(await SeatHold.countDocuments({ eventId })).toBe(heldSeats.length);
    expect(await Order.countDocuments({ eventId })).toBe(winners.length);
    for (const w of winners) {
      expect(await SeatHold.countDocuments({ orderId: w.body.order._id })).toBe(3);
    }
  });

  it("parallel holds by ONE user on different seats: only one active order", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [me] = await buyers(1);
    const results = await Promise.all(
      seatIds.slice(0, 10).map((s) => hold(me.headers, eventId, [s])),
    );
    expect(countStatuses(results)).toEqual({ 201: 1, 409: 9 });
    expect(await Order.countDocuments({ userId: me.user._id, status: "PENDING" })).toBe(1);
    expect(await SeatHold.countDocuments({ userId: me.user._id })).toBe(1);
  });
});

describe("hold rules", () => {
  it("a conflict on one seat holds none of the others", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a, b] = await buyers(2);
    await hold(a.headers, eventId, [seatIds[1]]);
    const res = await hold(b.headers, eventId, [seatIds[0], seatIds[1], seatIds[2]]);
    expect(res.status).toBe(409);
    expect(res.body.error.conflictingSeatIds).toEqual([seatIds[1]]);
    const snap = await snapshot(eventId);
    expect(snap.get(seatIds[0])).toBe("available");
    expect(snap.get(seatIds[2])).toBe("available");
    expect(await SeatHold.countDocuments({ eventId })).toBe(1);
  });

  it("a sold seat (live ticket) cannot be held", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    await Ticket.create({
      orderId: new mongoose.Types.ObjectId(),
      eventId,
      seatId: seatIds[0],
      userId: a.user._id,
    });
    const res = await hold(a.headers, eventId, [seatIds[0], seatIds[1]]);
    expect(res.status).toBe(409);
    expect(res.body.error.conflictingSeatIds).toEqual([seatIds[0]]);
    expect((await snapshot(eventId)).get(seatIds[0])).toBe("sold");
  });

  it("one active hold per user per event: the second gets 409 with the existing order id", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const first = await hold(a.headers, eventId, [seatIds[0]]);
    const second = await hold(a.headers, eventId, [seatIds[1]]);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("ACTIVE_HOLD_EXISTS");
    expect(second.body.error.orderId).toBe(first.body.order._id);
  });

  it("the one-hold rule is per event: a hold on another event is allowed", async () => {
    const one = await createPublishedEvent(app);
    const two = await createPublishedEvent(app);
    const [a] = await buyers(1);
    expect((await hold(a.headers, one.eventId, [one.seatIds[0]])).status).toBe(201);
    expect((await hold(a.headers, two.eventId, [two.seatIds[0]])).status).toBe(201);
  });

  it("returns serverNow and a holdExpiresAt 5 minutes out", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const res = await hold(a.headers, eventId, [seatIds[0]]);
    const { order, serverNow } = res.body;
    const ttl = Date.parse(order.holdExpiresAt) - Date.parse(serverNow);
    expect(ttl).toBeGreaterThan(295_000);
    expect(ttl).toBeLessThanOrEqual(300_000);
  });
});

describe("expiry", () => {
  it("an expired hold frees the seat immediately, before any sweep runs", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a, b] = await buyers(2);
    const first = await hold(a.headers, eventId, [seatIds[0]]);
    await expireNow(first.body.order._id);

    expect((await snapshot(eventId)).get(seatIds[0])).toBe("available");
    const res = await hold(b.headers, eventId, [seatIds[0]]);
    expect(res.status).toBe(201);
    expect((await Order.findById(first.body.order._id)).status).toBe("PENDING"); // not swept yet
  });

  it("the sweeper expires due orders, deletes their holds and broadcasts the release", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const { order } = (await hold(a.headers, eventId, [seatIds[0], seatIds[1]])).body;
    emitted = [];

    expect(await sweepExpiredHolds({ now: new Date(Date.now() + 301_000) })).toBe(1);

    expect((await Order.findById(order._id)).status).toBe("EXPIRED");
    expect(await SeatHold.countDocuments({ orderId: order._id })).toBe(0);
    expect(emitted).toContainEqual({
      name: "seats:update",
      eventId,
      changes: [
        { seatId: seatIds[0], status: "available" },
        { seatId: seatIds[1], status: "available" },
      ],
    });
    expect(emitted).toContainEqual({
      name: "hold:expired",
      userId: String(a.user._id),
      orderId: order._id,
    });
  });

  it("the sweeper never frees a seat that someone else re-held after expiry (compare-and-delete)", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a, b] = await buyers(2);
    const first = (await hold(a.headers, eventId, [seatIds[0], seatIds[1]])).body.order;
    await expireNow(first._id);
    await hold(b.headers, eventId, [seatIds[0]]); // B takes seat 0 of A's expired hold
    emitted = [];

    expect(await sweepExpiredHolds()).toBe(1);

    expect(await SeatHold.countDocuments({ seatId: seatIds[0] })).toBe(1); // B's hold survives
    expect((await snapshot(eventId)).get(seatIds[0])).toBe("held");
    const update = emitted.find((e) => e.name === "seats:update");
    expect(update.changes).toEqual([{ seatId: seatIds[1], status: "available" }]); // only seat 1
  });

  it("two sweepers racing expire each order exactly once", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const people = await buyers(5);
    for (const [i, p] of people.entries()) await hold(p.headers, eventId, [seatIds[i]]);
    emitted = [];
    const later = new Date(Date.now() + 301_000);

    const [x, y] = await Promise.all([
      sweepExpiredHolds({ now: later }),
      sweepExpiredHolds({ now: later }),
    ]);

    expect(x + y).toBe(5);
    expect(emitted.filter((e) => e.name === "hold:expired")).toHaveLength(5);
    expect(await Order.countDocuments({ status: "EXPIRED" })).toBe(5);
  });

  it("the sweeper leaves holds that are not due yet", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    await hold(a.headers, eventId, [seatIds[0]]);
    expect(await sweepExpiredHolds()).toBe(0);
    expect(await Order.countDocuments({ status: "PENDING" })).toBe(1);
  });

  it("a user's own expired, unswept order does not block their next hold", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const first = (await hold(a.headers, eventId, [seatIds[0]])).body.order;
    await expireNow(first._id);
    const second = await hold(a.headers, eventId, [seatIds[1]]);
    expect(second.status).toBe(201);
    expect((await Order.findById(first._id)).status).toBe("EXPIRED");
  });
});

describe("idempotency keys", () => {
  it("a retry with the same key returns the original order", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const one = await hold(a.headers, eventId, [seatIds[0]], "retry-key-0001");
    const two = await hold(a.headers, eventId, [seatIds[0]], "retry-key-0001");
    expect(two.status).toBe(201);
    expect(two.headers["idempotent-replayed"]).toBe("true");
    expect(two.body.order._id).toBe(one.body.order._id);
    expect(await Order.countDocuments({})).toBe(1);
  });

  it("10 concurrent requests with the same key create exactly one order, and all receive it", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        hold(a.headers, eventId, [seatIds[0], seatIds[1]], "burst-key-0001"),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(new Set(results.map((r) => r.body.order._id)).size).toBe(1);
    expect(await Order.countDocuments({})).toBe(1);
  });

  it("reusing a key for different seats is rejected with 422", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    await hold(a.headers, eventId, [seatIds[0]], "reused-key-0001");
    const res = await hold(a.headers, eventId, [seatIds[1]], "reused-key-0001");
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("keys are scoped per user", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a, b] = await buyers(2);
    const one = await hold(a.headers, eventId, [seatIds[0]], "shared-key-0001");
    const two = await hold(b.headers, eventId, [seatIds[1]], "shared-key-0001");
    expect(two.status).toBe(201);
    expect(two.body.order._id).not.toBe(one.body.order._id);
  });

  it("rejects a malformed key with 400", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    expect((await hold(a.headers, eventId, [seatIds[0]], "bad key!")).status).toBe(400);
  });
});

describe("release", () => {
  it("the owner can release; seats free up and the release is broadcast", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const { order } = (await hold(a.headers, eventId, [seatIds[0]])).body;
    emitted = [];
    const res = await release(a.headers, order._id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("CANCELLED");
    expect((await snapshot(eventId)).get(seatIds[0])).toBe("available");
    expect(emitted).toContainEqual({
      name: "seats:update",
      eventId,
      changes: [{ seatId: seatIds[0], status: "available" }],
    });
  });

  it("another user gets 404; releasing twice gets 409", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a, b] = await buyers(2);
    const { order } = (await hold(a.headers, eventId, [seatIds[0]])).body;
    expect((await release(b.headers, order._id)).status).toBe(404);
    expect((await release(a.headers, order._id)).status).toBe(200);
    const again = await release(a.headers, order._id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ORDER_NOT_PENDING");
  });

  it("after releasing, the same user can hold again without a key (regression: sparse index bug)", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const [a] = await buyers(1);
    const first = (await hold(a.headers, eventId, [seatIds[0]])).body.order;
    await release(a.headers, first._id);
    const second = await hold(a.headers, eventId, [seatIds[0]]);
    expect(second.status).toBe(201);
  });
});
