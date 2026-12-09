import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { startDb, stopDb, clearDb, buildApp, userWithAuth } from "./helpers.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";
import { EventStaff } from "../src/modules/staff/eventStaff.model.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

const DAY = 86_400_000;
const GOLD = 150000;
const SILVER = 50000;

/** A published event with two tiers of 10 seats each, built through the real API. */
async function twoTierEvent() {
  const org = await userWithAuth("organizer");
  const post = (path, body) => request(app).post(`/api/v1${path}`).set(org.headers).send(body);
  const ev = (
    await post("/events", {
      title: "Analytics show",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY),
      salesOpenAt: new Date(Date.now() - DAY),
      salesCloseAt: new Date(Date.now() + 29 * DAY),
    })
  ).body.event;
  const gold = (
    await post(`/events/${ev._id}/sections`, { name: "Gold", priceCents: GOLD, color: "#ffcc00" })
  ).body.section;
  const silver = (
    await post(`/events/${ev._id}/sections`, {
      name: "Silver",
      priceCents: SILVER,
      color: "#c0c0c0",
    })
  ).body.section;
  await post(`/events/${ev._id}/seat-map`, {
    sections: [
      { sectionId: gold._id, rows: 2, seatsPerRow: 5 },
      { sectionId: silver._id, rows: 2, seatsPerRow: 5 },
    ],
  });
  await post(`/events/${ev._id}/publish`);
  const seats = (await request(app).get(`/api/v1/events/${ev._id}/seats`)).body.seats;
  const of = (sectionId) => seats.filter((s) => s.sectionId === sectionId).map((s) => s.seatId);
  return {
    org,
    eventId: ev._id,
    gold: { ...gold, seats: of(gold._id) },
    silver: { ...silver, seats: of(silver._id) },
  };
}

/** Writes an order as the payment flow leaves it: PAID or REFUNDED with tickets, or a live hold. */
async function order(ev, status, items, { capturedAt = new Date(), holdUntil } = {}) {
  const userId = new mongoose.Types.ObjectId();
  const totalCents = items.reduce((n, i) => n + i.priceCents, 0);
  const paid = status === "PAID" || status === "REFUNDED";
  const o = await Order.create({
    userId,
    eventId: ev.eventId,
    items,
    totalCents,
    status,
    holdExpiresAt: holdUntil ?? new Date(Date.now() - DAY),
    ...(paid
      ? {
          payment: {
            providerPaymentId: `pay_${userId}`,
            amountCents: totalCents,
            method: "upi",
            capturedAt,
          },
        }
      : {}),
  });
  if (paid) {
    await Ticket.insertMany(
      items.map((i) => ({
        orderId: o._id,
        eventId: ev.eventId,
        seatId: i.seatId,
        userId,
        ...(status === "REFUNDED" ? { status: "CANCELLED", isLive: false } : {}),
      })),
    );
  }
  if (holdUntil) {
    await SeatHold.insertMany(
      items.map((i) => ({
        eventId: ev.eventId,
        seatId: i.seatId,
        orderId: o._id,
        userId,
        expiresAt: holdUntil,
      })),
    );
  }
  return o;
}
const item = (seatId, priceCents) => ({ seatId, priceCents });
const analytics = (ev, headers = ev.org.headers) =>
  request(app).get(`/api/v1/events/${ev.eventId}/analytics`).set(headers);

describe("organizer analytics", () => {
  it("counts only captured, retained money, by IST day, at the prices actually paid", async () => {
    const ev = await twoTierEvent();
    const [g0, g1, g2, g3, g4] = ev.gold.seats;
    const [s0, s1, s2, s3] = ev.silver.seats;
    // A: 2 Gold, captured 3:30 pm IST on 20 Nov.
    await order(ev, "PAID", [item(g0, GOLD), item(g1, GOLD)], {
      capturedAt: new Date("2026-11-20T10:00:00Z"),
    });
    // B: 1 Silver + 1 Gold, captured 18:31 UTC = 00:01 IST on 21 Nov (the next day in India).
    await order(ev, "PAID", [item(s0, SILVER), item(g2, GOLD)], {
      capturedAt: new Date("2026-11-20T18:31:00Z"),
    });
    // F: 1 Gold bought at an older, lower price; revenue must use what was paid.
    await order(ev, "PAID", [item(g4, 120000)], { capturedAt: new Date("2026-11-21T10:00:00Z") });
    // Not counted: a refunded order (its money went back), an expired one, a live hold.
    await order(ev, "REFUNDED", [item(g3, GOLD)], { capturedAt: new Date("2026-11-20T11:00:00Z") });
    await order(ev, "EXPIRED", [item(s1, SILVER)]);
    await order(ev, "PENDING", [item(s2, SILVER), item(s3, SILVER)], {
      holdUntil: new Date(Date.now() + 60_000),
    });

    const res = await analytics(ev);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ currency: "INR", timezone: "Asia/Kolkata" });
    expect(res.body.totals).toEqual({
      orders: 3,
      ticketsSold: 5,
      revenueCents: 620000,
      seats: 20,
      sold: 5,
      held: 2,
    });
    expect(res.body.salesByDay).toEqual([
      { date: "2026-11-20", orders: 1, tickets: 2, revenueCents: 300000 },
      { date: "2026-11-21", orders: 2, tickets: 3, revenueCents: 320000 },
    ]);
    const [gold, silver] = res.body.sections;
    expect(gold).toMatchObject({
      name: "Gold",
      seats: 10,
      sold: 4,
      held: 0,
      available: 6,
      revenueCents: 570000,
    });
    expect(silver).toMatchObject({
      name: "Silver",
      seats: 10,
      sold: 1,
      held: 2,
      available: 7,
      revenueCents: 50000,
    });
  });

  it("totals always agree with each other and with the data (randomised)", async () => {
    const ev = await twoTierEvent();
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const free = [
      ...ev.gold.seats.map((id) => [id, GOLD]),
      ...ev.silver.seats.map((id) => [id, SILVER]),
    ];
    const statuses = ["PAID", "PAID", "PAID", "REFUNDED", "EXPIRED", "CANCELLED"];
    const expected = { orders: 0, tickets: 0, revenue: 0, days: new Map() };
    while (free.length) {
      const n = Math.min(free.length, 1 + Math.floor(rand() * 3));
      const items = free
        .splice(0, n)
        .map(([id, price]) => item(id, price - Math.floor(rand() * 3) * 1000));
      const status = statuses[Math.floor(rand() * statuses.length)];
      const capturedAt = new Date(Date.UTC(2026, 10, 15) + Math.floor(rand() * 5 * DAY));
      await order(ev, status, items, { capturedAt });
      if (status !== "PAID") continue;
      const total = items.reduce((s, i) => s + i.priceCents, 0);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(capturedAt);
      expected.orders += 1;
      expected.tickets += items.length;
      expected.revenue += total;
      expected.days.set(day, (expected.days.get(day) ?? 0) + total);
    }
    expect(expected.orders).toBeGreaterThan(1); // the data really contains sales to count
    expect(await Order.countDocuments({ status: { $ne: "PAID" } })).toBeGreaterThan(0);
    const { totals, salesByDay, sections } = (await analytics(ev)).body;
    expect(totals.orders).toBe(expected.orders);
    expect(totals.ticketsSold).toBe(expected.tickets);
    expect(totals.revenueCents).toBe(expected.revenue);
    expect(totals.sold).toBe(await Ticket.countDocuments({ eventId: ev.eventId, isLive: true }));
    expect(Object.fromEntries(salesByDay.map((d) => [d.date, d.revenueCents]))).toEqual(
      Object.fromEntries([...expected.days].sort()),
    );
    // The three views of the same money add up to the same total.
    expect(salesByDay.reduce((n, d) => n + d.revenueCents, 0)).toBe(totals.revenueCents);
    expect(sections.reduce((n, s) => n + s.revenueCents, 0)).toBe(totals.revenueCents);
    expect(sections.reduce((n, s) => n + s.sold, 0)).toBe(totals.ticketsSold);
  });

  it("an event with no sales is all zeros", async () => {
    const ev = await twoTierEvent();
    const { totals, salesByDay, sections } = (await analytics(ev)).body;
    expect(totals).toEqual({
      orders: 0,
      ticketsSold: 0,
      revenueCents: 0,
      seats: 20,
      sold: 0,
      held: 0,
    });
    expect(salesByDay).toEqual([]);
    expect(sections.map((s) => s.available)).toEqual([10, 10]);
  });

  it("only the event's own organizer: others 404, other roles (admins too) 403", async () => {
    const ev = await twoTierEvent();
    expect((await analytics(ev, (await userWithAuth("organizer")).headers)).status).toBe(404);
    for (const role of ["user", "admin"]) {
      expect((await analytics(ev, (await userWithAuth(role)).headers)).status).toBe(403);
    }
    // The event's own gate staff get no organizer access either.
    const gate = await userWithAuth("user");
    await EventStaff.create({
      eventId: ev.eventId,
      staffId: gate.user._id,
      assignedBy: ev.org.user._id,
    });
    expect((await analytics(ev, gate.headers)).status).toBe(403);
    expect((await request(app).get(`/api/v1/events/${ev.eventId}/analytics`)).status).toBe(401);
  });
});
