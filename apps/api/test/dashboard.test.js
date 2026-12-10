// Upgrade U2: the organizer Dashboard summary (D9) and the read-only admin Events list (D10).
// Both count money by the per-event analytics rule (PAID orders only), so each is checked against
// what the existing analytics endpoint reports for the same events.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { startDb, stopDb, clearDb, buildApp, userWithAuth } from "./helpers.js";
import { Event } from "../src/modules/events/event.model.js";
import { Order } from "../src/modules/orders/order.model.js";
import { User } from "../src/modules/auth/user.model.js";
import { EventStaff } from "../src/modules/staff/eventStaff.model.js";
import { UPCOMING_LIMIT } from "../src/modules/analytics/analytics.service.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

const P = "/api/v1";
const DAY = 86_400_000;
const PRICE = 150000;

/** An event of `org`'s, built through the real API; published with 10 seats unless `draft`. */
async function eventOf(org, title, { days = 30, draft = false } = {}) {
  const post = (path, body) => request(app).post(`${P}${path}`).set(org.headers).send(body);
  const ev = (
    await post("/events", {
      title,
      venue: "Hall",
      startsAt: new Date(Date.now() + days * DAY),
      salesOpenAt: new Date(Date.now() - DAY),
      salesCloseAt: new Date(Date.now() + (days - 1) * DAY),
    })
  ).body.event;
  if (draft) return { _id: ev._id, seats: [] };
  const sec = (
    await post(`/events/${ev._id}/sections`, { name: "A", priceCents: PRICE, color: "#ffcc00" })
  ).body.section;
  await post(`/events/${ev._id}/seat-map`, {
    sections: [{ sectionId: sec._id, rows: 2, seatsPerRow: 5 }],
  });
  await post(`/events/${ev._id}/publish`);
  const seats = (await request(app).get(`${P}/events/${ev._id}/seats`)).body.seats;
  return { _id: ev._id, seats: seats.map((s) => s.seatId) };
}

/** An order as the payment flow leaves it (PAID or REFUNDED carry a captured payment). */
async function order(ev, status, seatIds) {
  const items = seatIds.map((seatId) => ({ seatId, priceCents: PRICE }));
  const totalCents = items.length * PRICE;
  const userId = new mongoose.Types.ObjectId();
  const paid = status === "PAID" || status === "REFUNDED";
  await Order.create({
    userId,
    eventId: ev._id,
    items,
    totalCents,
    status,
    holdExpiresAt: new Date(Date.now() + (status === "PENDING" ? 60_000 : -DAY)),
    ...(paid
      ? {
          payment: {
            providerPaymentId: `pay_${userId}`,
            amountCents: totalCents,
            method: "upi",
            capturedAt: new Date(),
          },
        }
      : {}),
  });
}

const get = (path, headers) => request(app).get(`${P}${path}`).set(headers);
const pick = ({ orders, ticketsSold, revenueCents }) => ({ orders, ticketsSold, revenueCents });

/** What the existing per-event analytics report for an event (the reference for both views). */
async function analyticsTotals(org, eventId) {
  const res = await get(`/events/${eventId}/analytics`, org.headers);
  expect(res.status).toBe(200);
  return pick(res.body.totals);
}

/**
 * Organizer A: two upcoming published events with sales, an upcoming draft, a cancelled event and
 * a past event (both with sales). Organizer B: one event with sales that A must never see.
 */
async function platform() {
  const a = await userWithAuth("organizer");
  const b = await userWithAuth("organizer");
  const soon = await eventOf(a, "Soon", { days: 5 });
  const later = await eventOf(a, "Later", { days: 20 });
  const draft = await eventOf(a, "Draft", { days: 10, draft: true });
  const cancelled = await eventOf(a, "Cancelled", { days: 8 });
  const past = await eventOf(a, "Past", { days: 40 });
  const other = await eventOf(b, "Other organizer", { days: 3 });
  await Event.updateOne({ _id: cancelled._id }, { status: "cancelled" });
  await Event.updateOne({ _id: past._id }, { startsAt: new Date(Date.now() - 2 * DAY) });

  await order(soon, "PAID", soon.seats.slice(0, 2));
  await order(soon, "PAID", soon.seats.slice(2, 3));
  await order(soon, "REFUNDED", soon.seats.slice(3, 4)); // money returned: never counted
  await order(soon, "PENDING", soon.seats.slice(4, 6)); // a live hold, not paid: never counted
  await order(later, "PAID", later.seats.slice(0, 3));
  await order(later, "EXPIRED", later.seats.slice(3, 4));
  await order(cancelled, "PAID", cancelled.seats.slice(0, 1));
  await order(past, "PAID", past.seats.slice(0, 4));
  await order(other, "PAID", other.seats.slice(0, 5));
  return { a, b, soon, later, draft, cancelled, past, other };
}

describe("organizer Dashboard summary (U2, D9)", () => {
  it("adds up exactly what each of the organizer's events' analytics report, and nothing else", async () => {
    const p = await platform();
    const res = await get("/me/organizer/summary", p.a.headers);
    expect(res.status).toBe(200);
    const s = res.body.summary;

    const own = [p.soon, p.later, p.draft, p.cancelled, p.past];
    const expected = { orders: 0, ticketsSold: 0, revenueCents: 0 };
    for (const ev of own) {
      const t = await analyticsTotals(p.a, ev._id);
      for (const k of Object.keys(expected)) expected[k] += t[k];
    }
    expect(s.sales).toEqual(expected);
    // Spelled out: 2 + 1 (soon) + 3 (later) + 1 (cancelled) + 4 (past) tickets in 5 paid orders.
    expect(s.sales).toEqual({ orders: 5, ticketsSold: 11, revenueCents: 11 * PRICE });

    expect(s.eventsByStatus).toEqual({ draft: 1, published: 3, cancelled: 1 });
    expect(s.totalEvents).toBe(5);
    expect(s.currency).toBe("INR");
  });

  it("upcoming: not started and not cancelled, drafts included, soonest first, each with its own sales", async () => {
    const p = await platform();
    const { upcoming } = (await get("/me/organizer/summary", p.a.headers)).body.summary;
    expect(upcoming.map((e) => e.title)).toEqual(["Soon", "Draft", "Later"]);
    expect(upcoming.map((e) => e.status)).toEqual(["published", "draft", "published"]);
    const byTitle = Object.fromEntries(upcoming.map((e) => [e.title, e]));
    expect(pick(byTitle.Soon)).toEqual(await analyticsTotals(p.a, p.soon._id));
    expect(pick(byTitle.Later)).toEqual(await analyticsTotals(p.a, p.later._id));
    expect(pick(byTitle.Draft)).toEqual({ orders: 0, ticketsSold: 0, revenueCents: 0 });
    for (const e of upcoming) {
      expect(Object.keys(e).sort()).toEqual([
        "_id",
        "orders",
        "revenueCents",
        "startsAt",
        "status",
        "ticketsSold",
        "title",
        "venue",
      ]);
    }
  });

  it(`upcoming is capped at ${UPCOMING_LIMIT}, in date order whatever the creation order`, async () => {
    const org = await userWithAuth("organizer");
    for (let i = 0; i < UPCOMING_LIMIT + 2; i++) {
      // Created latest-date first, so date order is the reverse of creation order.
      await eventOf(org, `E${UPCOMING_LIMIT + 2 - i}`, {
        days: 10 * (UPCOMING_LIMIT + 2 - i),
        draft: true,
      });
    }
    const { upcoming, totalEvents } = (await get("/me/organizer/summary", org.headers)).body
      .summary;
    expect(totalEvents).toBe(UPCOMING_LIMIT + 2);
    expect(upcoming.map((e) => e.title)).toEqual(["E1", "E2", "E3", "E4", "E5"]);
  });

  it("an organizer with no events gets zeros for every status and no upcoming events", async () => {
    const org = await userWithAuth("organizer");
    await eventOf(await userWithAuth("organizer"), "Someone else's", { days: 4 });
    const res = await get("/me/organizer/summary", org.headers);
    expect(res.body.summary).toMatchObject({
      eventsByStatus: { draft: 0, published: 0, cancelled: 0 },
      totalEvents: 0,
      upcoming: [],
      sales: { orders: 0, ticketsSold: 0, revenueCents: 0 },
    });
  });

  it("organizers only: users, gate users and admins get 403; anonymous 401", async () => {
    const p = await platform();
    const gate = await userWithAuth("user");
    await EventStaff.create({
      eventId: p.soon._id,
      staffId: gate.user._id,
      assignedBy: p.a.user._id,
    });
    for (const who of [await userWithAuth("user"), gate, await userWithAuth("admin")]) {
      const res = await get("/me/organizer/summary", who.headers);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
    expect((await request(app).get(`${P}/me/organizer/summary`)).status).toBe(401);
  });
});

describe("admin Events list (U2, D10)", () => {
  it("every event of every status and organizer, latest date first, with paid sales as analytics count them", async () => {
    const p = await platform();
    const admin = await userWithAuth("admin");
    const res = await get("/admin/events", admin.headers);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 6, page: 1, limit: 20, pages: 1 });
    expect(res.body.items.map((e) => e.title)).toEqual([
      "Later",
      "Draft",
      "Cancelled",
      "Soon",
      "Other organizer",
      "Past",
    ]);
    const owner = { [p.other._id]: p.b };
    for (const e of res.body.items) {
      const org = owner[e._id] ?? p.a;
      expect(e.organizer).toEqual({
        _id: String(org.user._id),
        name: org.user.name,
        email: org.user.email,
      });
      expect(e.sales).toEqual(await analyticsTotals(org, e._id));
      expect(Object.keys(e).sort()).toEqual([
        "_id",
        "createdAt",
        "organizer",
        "sales",
        "startsAt",
        "status",
        "title",
        "venue",
      ]);
    }
  });

  it("filters by status, pages without gaps or repeats, and rejects an unknown status", async () => {
    await platform();
    const admin = await userWithAuth("admin");
    const titles = async (q) =>
      (await get(`/admin/events${q}`, admin.headers)).body.items.map((e) => e.title);
    expect(await titles("?status=cancelled")).toEqual(["Cancelled"]);
    expect(await titles("?status=draft")).toEqual(["Draft"]);
    expect(await titles("?status=published")).toEqual(["Later", "Soon", "Other organizer", "Past"]);

    const all = await titles("");
    const paged = [];
    for (let page = 1; page <= 3; page++) paged.push(...(await titles(`?limit=2&page=${page}`)));
    expect(paged).toEqual(all);
    expect((await get("/admin/events?limit=2", admin.headers)).body).toMatchObject({
      total: 6,
      pages: 3,
    });

    const bad = await get("/admin/events?status=archived", admin.headers);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("an event whose organizer account is gone is still listed, with no organizer", async () => {
    const p = await platform();
    await User.deleteOne({ _id: p.b.user._id });
    const admin = await userWithAuth("admin");
    const items = (await get("/admin/events", admin.headers)).body.items;
    expect(items.find((e) => e.title === "Other organizer").organizer).toBeNull();
    expect(items.filter((e) => e.organizer === null)).toHaveLength(1);
  });

  it("read-only and admins only: the list changes nothing; others get 403, anonymous 401", async () => {
    const p = await platform();
    const admin = await userWithAuth("admin");
    const snapshot = async () =>
      JSON.stringify([
        await Event.find().sort({ _id: 1 }).lean(),
        await Order.find().sort({ _id: 1 }).lean(),
      ]);
    const before = await snapshot();
    await get("/admin/events", admin.headers);
    await get("/admin/events?status=published&page=2&limit=1", admin.headers);
    expect(await snapshot()).toBe(before);

    for (const who of [await userWithAuth("user"), p.a, await userWithAuth("organizer")]) {
      expect((await get("/admin/events", who.headers)).status).toBe(403);
    }
    // The role is read from the database: an admin demoted a moment ago is refused at once.
    await User.updateOne({ _id: admin.user._id }, { role: "user" });
    expect((await get("/admin/events", admin.headers)).status).toBe(403);
    expect((await request(app).get(`${P}/admin/events`)).status).toBe(401);
  });
});
