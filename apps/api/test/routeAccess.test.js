// Phase 9 security review: every HTTP route, its role rule and its ownership rule, checked together.
// The inventory test fails when a route is added without being classified here, so no route can
// ship without someone deciding who may call it.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { startDb, stopDb, buildApp, userWithAuth, createPublishedEvent } from "./helpers.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";

const ROLES = ["buyer", "organizer", "staff", "admin"];
const P = "/api/v1";

/**
 * Who may call each route. public: anyone (webhooks authenticate by signature, auth routes by
 * password or cookie); any: any signed-in account (ownership still applies); otherwise the roles.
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
  [`POST ${P}/events`]: ["organizer"],
  [`PATCH ${P}/events/:id`]: ["organizer"],
  [`POST ${P}/events/:id/sections`]: ["organizer"],
  [`PATCH ${P}/events/:id/sections/:sectionId`]: ["organizer"],
  [`DELETE ${P}/events/:id/sections/:sectionId`]: ["organizer"],
  [`POST ${P}/events/:id/seat-map`]: ["organizer"],
  [`POST ${P}/events/:id/publish`]: ["organizer"],
  [`POST ${P}/events/:id/holds`]: ["buyer"],
  [`GET ${P}/events/:id/staff`]: ["organizer"],
  [`POST ${P}/events/:id/staff`]: ["organizer"],
  [`DELETE ${P}/events/:id/staff/:staffId`]: ["organizer"],
  [`GET ${P}/me/assignments`]: ["staff"],
  [`GET ${P}/orders/:id`]: "any",
  [`DELETE ${P}/orders/:id/hold`]: ["buyer"],
  [`POST ${P}/orders/:id/checkout`]: ["buyer"],
  [`POST ${P}/orders/:id/payment`]: ["buyer"],
  [`GET ${P}/me/tickets`]: "any",
  [`GET ${P}/tickets/:id/qr`]: "any",
  [`POST ${P}/scan`]: ["staff"],
  [`GET ${P}/me/scans`]: ["staff"],
  [`POST ${P}/me/organizer-application`]: ["buyer"],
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
  for (const role of ROLES) users[role] = await userWithAuth(role);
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

  it("every role-limited route refuses every other role with 403, admins included", async () => {
    let checked = 0;
    for (const [route, rule] of protectedRoutes) {
      if (rule === "any") continue;
      for (const role of ROLES.filter((r) => !rule.includes(r))) {
        const res = await call(app, route, users[role].headers);
        expect(res.status, `${role} -> ${route}`).toBe(403);
        expect(res.body.error.code, `${role} -> ${route}`).toBe("FORBIDDEN");
        checked += 1;
      }
    }
    // The loop really ran: every role-limited route against each role it excludes (96 today).
    const expected = protectedRoutes
      .filter(([, rule]) => rule !== "any")
      .reduce((n, [, rule]) => n + ROLES.length - rule.length, 0);
    expect(checked).toBe(expected);
    expect(checked).toBeGreaterThanOrEqual(96);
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
      ["post", `/events/${id}/staff`, { email: users.staff.user.email }],
      ["delete", `/events/${id}/staff/${users.staff.user._id}`],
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

  it("buyer routes: another buyer's order and ticket", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const owner = await userWithAuth("buyer");
    const other = await userWithAuth("buyer");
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
