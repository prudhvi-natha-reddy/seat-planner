// Phase 9 security review: every HTTP route, its role rule and its ownership rule, checked together.
// The inventory test fails when a route is added without being classified here, so no route can
// ship without someone deciding who may call it.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { startDb, stopDb, buildApp, userWithAuth, createPublishedEvent } from "./helpers.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { EventStaff } from "../src/modules/staff/eventStaff.model.js";

/**
 * Who calls (Upgrade U1): the three roles, plus "gate", a `user` with an active gate assignment.
 * Gate access is not a role (D1, D2, D5): a plain `user` is refused on gate routes.
 */
const SUBJECTS = ["user", "gate", "organizer", "admin"];
const USER = ["user", "gate"];
const P = "/api/v1";

/**
 * Who may call each route. public: anyone (webhooks authenticate by signature, auth routes by
 * password or cookie); any: any signed-in account (ownership still applies); otherwise the subjects.
 */
const POLICY = {
  "GET /healthz": "public",
  "GET /readyz": "public",
  "POST /api/v1/webhooks/razorpay": "public",
  [`POST ${P}/auth/register`]: "public",
  [`POST ${P}/auth/login`]: "public",
  [`POST ${P}/auth/refresh`]: "public",
  [`POST ${P}/auth/logout`]: "public",
  [`GET ${P}/me`]: "any",
  [`GET ${P}/events`]: "public",
  [`GET ${P}/events/:id`]: "public",
  [`GET ${P}/events/:id/seats`]: "public",
  [`GET ${P}/events/:id/analytics`]: ["organizer"],
  [`GET ${P}/me/events`]: ["organizer"],
  [`GET ${P}/me/organizer/summary`]: ["organizer"], // Upgrade U2 (D9)
  [`POST ${P}/events`]: ["organizer"],
  [`PATCH ${P}/events/:id`]: ["organizer"],
  [`POST ${P}/events/:id/sections`]: ["organizer"],
  [`PATCH ${P}/events/:id/sections/:sectionId`]: ["organizer"],
  [`DELETE ${P}/events/:id/sections/:sectionId`]: ["organizer"],
  [`POST ${P}/events/:id/seat-map`]: ["organizer"],
  [`POST ${P}/events/:id/publish`]: ["organizer"],
  [`POST ${P}/events/:id/holds`]: USER,
  [`GET ${P}/events/:id/staff`]: ["organizer"],
  [`POST ${P}/events/:id/staff`]: ["organizer"],
  [`DELETE ${P}/events/:id/staff/:staffId`]: ["organizer"],
  [`GET ${P}/me/assignments`]: USER, // a user with no assignment gets an empty list
  [`GET ${P}/orders/:id`]: "any",
  [`DELETE ${P}/orders/:id/hold`]: USER,
  [`POST ${P}/orders/:id/checkout`]: USER,
  [`POST ${P}/orders/:id/payment`]: USER,
  [`GET ${P}/me/tickets`]: "any",
  [`GET ${P}/tickets/:id/qr`]: "any",
  [`POST ${P}/scan`]: ["gate"],
  [`GET ${P}/me/scans`]: ["gate"],
  [`POST ${P}/me/organizer-application`]: USER,
  [`GET ${P}/me/organizer-application`]: "any",
  [`GET ${P}/admin/stats`]: ["admin"],
  [`GET ${P}/admin/users`]: ["admin"],
  [`PATCH ${P}/admin/users/:id/role`]: ["admin"],
  [`GET ${P}/admin/applications`]: ["admin"],
  [`POST ${P}/admin/applications/:id/approve`]: ["admin"],
  [`POST ${P}/admin/applications/:id/reject`]: ["admin"],
  [`GET ${P}/admin/orders`]: ["admin"],
  [`GET ${P}/admin/orders/:id`]: ["admin"],
  [`POST ${P}/admin/orders/:id/release`]: ["admin"],
  [`POST ${P}/admin/orders/:id/refund`]: ["admin"],
  [`POST ${P}/admin/orders/:id/refund/retry`]: ["admin"],
  [`GET ${P}/admin/audit`]: ["admin"],
  [`GET ${P}/admin/events`]: ["admin"], // Upgrade U2 (D10)
};

/** "/^\/api\/v1\/?(?=\/|$)/i" -> "/api/v1" (how Express 4 stores a router's mount path). */
const mountPath = (layer) =>
  layer.regexp.fast_slash
    ? ""
    : layer.regexp.source
        .replace(/^\^/, "")
        .replace(/\\\/\?\(\?=\\\/\|\$\)$/, "")
        .replace(/\\\//g, "/");

/** Every "METHOD /path" the app answers, read from Express's own routing table. */
function listRoutes(stack, prefix = "") {
  return stack.flatMap((layer) => {
    if (layer.route) {
      return Object.keys(layer.route.methods)
        .filter((m) => m !== "_all")
        .map((m) => `${m.toUpperCase()} ${prefix}${layer.route.path}`);
    }
    if (layer.name === "router") return listRoutes(layer.handle.stack, prefix + mountPath(layer));
    return [];
  });
}

const fakeId = () => String(new mongoose.Types.ObjectId());
const fill = (route) =>
  route.replace(/:id|:sectionId|:staffId/g, () => fakeId()).replace(/^\S+ /, "");
const call = (app, route, headers = {}) => {
  const method = route.split(" ")[0].toLowerCase();
  return request(app)[method](fill(route)).set(headers).send({});
};

/** One request to /api/v1 with a method chosen at run time. */
const send = (method, path, headers, body = {}) => {
  const req = request(app);
  return req[method](`${P}${path}`).set(headers).send(body);
};

let app;
const users = {};
beforeAll(async () => {
  await startDb();
  app = buildApp();
  for (const role of ["user", "organizer", "admin"]) users[role] = await userWithAuth(role);
  users.gate = await userWithAuth("user");
  const ev = await createPublishedEvent(app);
  await EventStaff.create({
    eventId: ev.eventId,
    staffId: users.gate.user._id,
    assignedBy: ev.org.user._id,
  });
});
afterAll(stopDb);

describe("every route is classified", () => {
  it("the app's routes are exactly the routes in the policy table", () => {
    const routes = listRoutes(app._router.stack).sort();
    expect(routes).toEqual(Object.keys(POLICY).sort());
  });
});

describe("role authorization", () => {
  const protectedRoutes = Object.entries(POLICY).filter(([, rule]) => rule !== "public");

  it("every protected route refuses anonymous callers with 401", async () => {
    for (const [route] of protectedRoutes) {
      const res = await call(app, route);
      expect(res.status, route).toBe(401);
      expect(res.body.error.code, route).toBe("UNAUTHENTICATED");
    }
  });

  it("every role-limited route refuses every other caller with 403, admins included", async () => {
    let checked = 0;
    for (const [route, rule] of protectedRoutes) {
      if (rule === "any") continue;
      for (const who of SUBJECTS.filter((s) => !rule.includes(s))) {
        const res = await call(app, route, users[who].headers);
        expect(res.status, `${who} -> ${route}`).toBe(403);
        expect(res.body.error.code, `${who} -> ${route}`).toBe("FORBIDDEN");
        checked += 1;
      }
    }
    // The loop really ran: every role-limited route against each caller it excludes (96 since U2's
    // two read routes; 90 at U1, where `user` and `gate` began sharing the user routes).
    const expected = protectedRoutes
      .filter(([, rule]) => rule !== "any")
      .reduce((n, [, rule]) => n + SUBJECTS.length - rule.length, 0);
    expect(checked).toBe(expected);
    expect(checked).toBeGreaterThanOrEqual(96);
  });

  it("every protected route lets in each caller it lists (whatever the answer, never 401 or 403)", async () => {
    let checked = 0;
    for (const [route, rule] of protectedRoutes) {
      for (const who of rule === "any" ? SUBJECTS : rule) {
        const res = await call(app, route, users[who].headers);
        expect([401, 403], `${who} -> ${route}: ${res.status}`).not.toContain(res.status);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(50);
  });
});

describe("resource ownership: another account's resources are 404, never 403 or 200", () => {
  it("organizer routes: another organizer's event, its tiers and its staff", async () => {
    const owner = await userWithAuth("organizer");
    const other = await userWithAuth("organizer");
    const post = (path, body) => request(app).post(`${P}${path}`).set(owner.headers).send(body);
    const ev = (
      await post("/events", {
        title: "Draft",
        venue: "Hall",
        startsAt: new Date(Date.now() + 30 * 86_400_000),
        salesOpenAt: new Date(Date.now() - 86_400_000),
        salesCloseAt: new Date(Date.now() + 29 * 86_400_000),
      })
    ).body.event;
    const sec = (
      await post(`/events/${ev._id}/sections`, { name: "A", priceCents: 100, color: "#ffcc00" })
    ).body.section;
    const id = ev._id;
    // Valid bodies, so the 404 comes from the ownership check and not from validation.
    const cases = [
      ["get", `/events/${id}`],
      ["get", `/events/${id}/seats`],
      ["get", `/events/${id}/analytics`],
      ["patch", `/events/${id}`, { title: "Mine now" }],
      ["post", `/events/${id}/sections`, { name: "B", priceCents: 100, color: "#ffcc00" }],
      ["patch", `/events/${id}/sections/${sec._id}`, { name: "Mine" }],
      ["delete", `/events/${id}/sections/${sec._id}`],
      [
        "post",
        `/events/${id}/seat-map`,
        { sections: [{ sectionId: sec._id, rows: 1, seatsPerRow: 1 }] },
      ],
      ["post", `/events/${id}/publish`],
      ["get", `/events/${id}/staff`],
      ["post", `/events/${id}/staff`, { email: users.gate.user.email }],
      ["delete", `/events/${id}/staff/${users.gate.user._id}`],
    ];
    for (const [method, path, body] of cases) {
      const res = await send(method, path, other.headers, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    // ...and nothing changed: the owner still sees the original draft and tier.
    const mine = await request(app).get(`${P}/events/${id}`).set(owner.headers);
    expect(mine.body.event.title).toBe("Draft");
    expect(mine.body.sections.map((s) => s.name)).toEqual(["A"]);
  });

  it("user routes: another user's order and ticket", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const owner = await userWithAuth("user");
    const other = await userWithAuth("user");
    const held = await request(app)
      .post(`${P}/events/${eventId}/holds`)
      .set(owner.headers)
      .send({ seatIds: [seatIds[0]] });
    expect(held.status).toBe(201);
    const orderId = held.body.order._id;
    const ticket = await Ticket.create({
      orderId,
      eventId,
      seatId: seatIds[1],
      userId: owner.user._id,
    });
    const signed = {
      razorpay_order_id: "order_abc123",
      razorpay_payment_id: "pay_abc123",
      razorpay_signature: "a".repeat(64),
    };
    const cases = [
      ["get", `/orders/${orderId}`],
      ["delete", `/orders/${orderId}/hold`],
      ["post", `/orders/${orderId}/checkout`],
      ["post", `/orders/${orderId}/payment`, signed],
      ["get", `/tickets/${ticket._id}/qr`],
    ];
    for (const [method, path, body] of cases) {
      const res = await send(method, path, other.headers, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    const mine = await request(app).get(`${P}/orders/${orderId}`).set(owner.headers);
    expect(mine.body.order.status).toBe("PENDING"); // the other buyer's release did nothing
    const theirs = await request(app).get(`${P}/me/tickets`).set(other.headers);
    expect(theirs.body.tickets).toEqual([]);
  });
});
