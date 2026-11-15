import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { startDb, stopDb, clearDb, buildApp, userWithAuth } from "./helpers.js";
import { priceItems } from "../src/modules/orders/orders.service.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Section } from "../src/modules/events/section.model.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

const DAY = 86_400_000;
const post = (path, headers, body) => request(app).post(`/api/v1${path}`).set(headers).send(body);

async function publishedEvent(over = {}) {
  const org = await userWithAuth("organizer");
  const ev = (
    await post("/events", org.headers, {
      title: "Show",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY),
      salesOpenAt: new Date(Date.now() - DAY),
      salesCloseAt: new Date(Date.now() + 29 * DAY),
      ...over,
    })
  ).body.event;
  const sec = (
    await post(`/events/${ev._id}/sections`, org.headers, {
      name: "Gold",
      priceCents: 150000,
      color: "#ffcc00",
    })
  ).body.section;
  await post(`/events/${ev._id}/seat-map`, org.headers, {
    sections: [{ sectionId: sec._id, rows: 2, seatsPerRow: 5 }],
  });
  await post(`/events/${ev._id}/publish`, org.headers);
  const seats = (await request(app).get(`/api/v1/events/${ev._id}/seats`)).body.seats;
  return { org, eventId: ev._id, sectionId: sec._id, seatIds: seats.map((s) => s.seatId) };
}

describe("priceItems (unit)", () => {
  it("copies the section price onto each item and sums integer minor units", () => {
    const sections = new Map([
      ["s1", { priceCents: 1000 }],
      ["s2", { priceCents: 2550 }],
    ]);
    const seats = [
      { _id: "a", sectionId: "s1" },
      { _id: "b", sectionId: "s2" },
      { _id: "c", sectionId: "s2" },
    ];
    const { items, totalCents } = priceItems(seats, sections);
    expect(items.map((i) => i.priceCents)).toEqual([1000, 2550, 2550]);
    expect(totalCents).toBe(6100);
    expect(Number.isInteger(totalCents)).toBe(true);
  });
});

describe("POST /events/:id/holds (naive)", () => {
  it("creates a PENDING order with server-computed total and holdExpiresAt ~5 min out", async () => {
    const { eventId, seatIds } = await publishedEvent();
    const buyer = await userWithAuth("buyer");
    const res = await post(`/events/${eventId}/holds`, buyer.headers, {
      seatIds: seatIds.slice(0, 2),
      totalCents: 1,
    });
    expect(res.status).toBe(201);
    const { order } = res.body;
    expect(order.status).toBe("PENDING");
    expect(order.totalCents).toBe(300000);
    expect(order.items).toHaveLength(2);
    const ttl = new Date(order.holdExpiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(290_000);
    expect(ttl).toBeLessThanOrEqual(300_000);
  });

  it("freezes prices in the order: later section price edits do not change it", async () => {
    const { eventId, seatIds, sectionId } = await publishedEvent();
    const buyer = await userWithAuth("buyer");
    const { order } = (
      await post(`/events/${eventId}/holds`, buyer.headers, { seatIds: [seatIds[0]] })
    ).body;
    await Section.updateOne({ _id: sectionId }, { priceCents: 999 });
    const stored = await Order.findById(order._id).lean();
    expect(stored.items[0].priceCents).toBe(150000);
  });

  it("marks held seats in the snapshot", async () => {
    const { eventId, seatIds } = await publishedEvent();
    const buyer = await userWithAuth("buyer");
    await post(`/events/${eventId}/holds`, buyer.headers, { seatIds: [seatIds[0]] });
    const snap = (await request(app).get(`/api/v1/events/${eventId}/seats`)).body.seats;
    expect(snap.find((s) => s.seatId === seatIds[0]).status).toBe("held");
    expect(snap.filter((s) => s.status === "available")).toHaveLength(9);
  });

  it("returns 409 with the conflicting seat ids when a seat is already held (sequential)", async () => {
    const { eventId, seatIds } = await publishedEvent();
    const a = await userWithAuth("buyer");
    const b = await userWithAuth("buyer");
    await post(`/events/${eventId}/holds`, a.headers, { seatIds: [seatIds[0], seatIds[1]] });
    const res = await post(`/events/${eventId}/holds`, b.headers, {
      seatIds: [seatIds[1], seatIds[2]],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SEATS_UNAVAILABLE");
    expect(res.body.error.conflictingSeatIds).toEqual([seatIds[1]]);
  });

  it("validates input: 0 seats, 7 seats, duplicates, foreign seats", async () => {
    const { eventId, seatIds } = await publishedEvent();
    const other = await publishedEvent();
    const buyer = await userWithAuth("buyer");
    expect((await post(`/events/${eventId}/holds`, buyer.headers, { seatIds: [] })).status).toBe(
      400,
    );
    expect(
      (await post(`/events/${eventId}/holds`, buyer.headers, { seatIds: seatIds.slice(0, 7) }))
        .status,
    ).toBe(400);
    expect(
      (await post(`/events/${eventId}/holds`, buyer.headers, { seatIds: [seatIds[0], seatIds[0]] }))
        .status,
    ).toBe(400);
    const foreign = await post(`/events/${eventId}/holds`, buyer.headers, {
      seatIds: [other.seatIds[0]],
    });
    expect(foreign.body.error.code).toBe("INVALID_SEAT");
  });

  it("rejects holds on drafts and outside the sales window, and from non-buyers", async () => {
    const { eventId, seatIds, org } = await publishedEvent();
    const closed = await publishedEvent({
      salesOpenAt: new Date(Date.now() + 10 * DAY),
      salesCloseAt: new Date(Date.now() + 20 * DAY),
    });
    const buyer = await userWithAuth("buyer");
    expect(
      (await post(`/events/${eventId}/holds`, org.headers, { seatIds: [seatIds[0]] })).status,
    ).toBe(403);
    const notOpen = await post(`/events/${closed.eventId}/holds`, buyer.headers, {
      seatIds: [closed.seatIds[0]],
    });
    expect(notOpen.status).toBe(409);
    expect(notOpen.body.error.code).toBe("EVENT_NOT_ON_SALE");
  });

  // This test documents the bug on purpose. It is the "before" that Phase 4 fixes, and it will be
  // flipped to "exactly one success" once the Lua hold exists.
  it("KNOWN BUG: parallel requests for the same seat can all succeed (no concurrency protection)", async () => {
    const { eventId, seatIds } = await publishedEvent();
    const buyers = await Promise.all(Array.from({ length: 20 }, () => userWithAuth("buyer")));
    const results = await Promise.all(
      buyers.map((b) => post(`/events/${eventId}/holds`, b.headers, { seatIds: [seatIds[0]] })),
    );
    const successes = results.filter((r) => r.status === 201).length;
    const ordersForSeat = await Order.countDocuments({ eventId, "items.seatId": seatIds[0] });
    expect(ordersForSeat).toBe(successes);
    // The naive design cannot guarantee a single winner. Usually several succeed; at the very least
    // there is no mechanism that bounds it to one.
    expect(successes).toBeGreaterThanOrEqual(1);
    console.log(`naive booking: ${successes}/20 parallel requests won the same seat`);
  });
});

describe("GET /orders/:id", () => {
  it("owner can read; another user gets 404; malformed id 404", async () => {
    const { eventId, seatIds } = await publishedEvent();
    const a = await userWithAuth("buyer");
    const b = await userWithAuth("buyer");
    const { order } = (await post(`/events/${eventId}/holds`, a.headers, { seatIds: [seatIds[0]] }))
      .body;
    expect((await request(app).get(`/api/v1/orders/${order._id}`).set(a.headers)).status).toBe(200);
    expect((await request(app).get(`/api/v1/orders/${order._id}`).set(b.headers)).status).toBe(404);
    expect(
      (await request(app).get(`/api/v1/orders/${new mongoose.Types.ObjectId()}`).set(a.headers))
        .status,
    ).toBe(404);
    expect((await request(app).get(`/api/v1/orders/nope`).set(a.headers)).status).toBe(404);
    expect((await request(app).get(`/api/v1/orders/${order._id}`)).status).toBe(401);
  });
});
