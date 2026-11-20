import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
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
const hold = (headers, eventId, body) =>
  request(app).post(`/api/v1/events/${eventId}/holds`).set(headers).send(body);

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
  });
});

describe("POST /events/:id/holds", () => {
  it("creates a PENDING order with a server-computed total (client totals are ignored)", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const buyer = await userWithAuth("buyer");
    const res = await hold(buyer.headers, eventId, { seatIds: seatIds.slice(0, 2), totalCents: 1 });
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({ status: "PENDING", totalCents: 300000 });
    expect(res.body.order.items).toHaveLength(2);
  });

  it("freezes prices in the order: later section price edits do not change it", async () => {
    const { eventId, seatIds, sectionId } = await createPublishedEvent(app);
    const buyer = await userWithAuth("buyer");
    const { order } = (await hold(buyer.headers, eventId, { seatIds: [seatIds[0]] })).body;
    await Section.updateOne({ _id: sectionId }, { priceCents: 999 });
    expect((await Order.findById(order._id).lean()).items[0].priceCents).toBe(150000);
  });

  it("validates input: 0 seats, 7 seats, duplicates, foreign seats", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const other = await createPublishedEvent(app);
    const buyer = await userWithAuth("buyer");
    expect((await hold(buyer.headers, eventId, { seatIds: [] })).status).toBe(400);
    expect((await hold(buyer.headers, eventId, { seatIds: seatIds.slice(0, 7) })).status).toBe(400);
    expect((await hold(buyer.headers, eventId, { seatIds: [seatIds[0], seatIds[0]] })).status).toBe(
      400,
    );
    const foreign = await hold(buyer.headers, eventId, { seatIds: [other.seatIds[0]] });
    expect(foreign.body.error.code).toBe("INVALID_SEAT");
  });

  it("rejects holds outside the sales window and from non-buyers", async () => {
    const { eventId, seatIds, org } = await createPublishedEvent(app);
    const closed = await createPublishedEvent(app, {
      salesOpenAt: new Date(Date.now() + 10 * DAY),
      salesCloseAt: new Date(Date.now() + 20 * DAY),
    });
    const buyer = await userWithAuth("buyer");
    expect((await hold(org.headers, eventId, { seatIds: [seatIds[0]] })).status).toBe(403);
    const notOpen = await hold(buyer.headers, closed.eventId, { seatIds: [closed.seatIds[0]] });
    expect(notOpen.status).toBe(409);
    expect(notOpen.body.error.code).toBe("EVENT_NOT_ON_SALE");
  });
});

describe("GET /orders/:id", () => {
  it("owner can read (with serverNow); another user gets 404; malformed id 404; anonymous 401", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const a = await userWithAuth("buyer");
    const b = await userWithAuth("buyer");
    const { order } = (await hold(a.headers, eventId, { seatIds: [seatIds[0]] })).body;
    const mine = await request(app).get(`/api/v1/orders/${order._id}`).set(a.headers);
    expect(mine.status).toBe(200);
    expect(Date.parse(mine.body.serverNow)).not.toBeNaN();
    expect((await request(app).get(`/api/v1/orders/${order._id}`).set(b.headers)).status).toBe(404);
    const ghost = new mongoose.Types.ObjectId();
    expect((await request(app).get(`/api/v1/orders/${ghost}`).set(a.headers)).status).toBe(404);
    expect((await request(app).get(`/api/v1/orders/nope`).set(a.headers)).status).toBe(404);
    expect((await request(app).get(`/api/v1/orders/${order._id}`)).status).toBe(401);
  });
});
