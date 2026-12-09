import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import mongoose from "mongoose";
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
import { createOutboxHandlers } from "../src/modules/outbox/outbox.handlers.js";
import { runOutboxOnce } from "../src/modules/outbox/outbox.js";
import { User } from "../src/modules/auth/user.model.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";
import { OutboxJob } from "../src/modules/outbox/outboxJob.model.js";
import { EventStaff } from "../src/modules/staff/eventStaff.model.js";
import { AuditLog } from "../src/modules/admin/auditLog.model.js";
import { PurchaseCount } from "../src/modules/purchases/purchaseCount.model.js";
import { OrganizerApplication } from "../src/modules/applications/organizerApplication.model.js";
import { qrPayloadFor } from "../src/modules/tickets/tickets.service.js";

let rzp;
let server;
let app;
let sent;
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
afterEach(() => vi.restoreAllMocks());

const api = (method, path, headers) => {
  const call = request(server)[method];
  return call(`/api/v1${path}`).set(headers ?? {});
};
const REASON = { reason: "Customer asked support by phone" };
const audits = (filter = {}) => AuditLog.countDocuments(filter);

/** A buyer with a PAID order of `n` seats, through the real hold -> checkout -> webhook flow. */
async function paidOrder(n = 2, event) {
  const ev = event ?? (await createPublishedEvent(app));
  const buyer = await userWithAuth("user");
  const held = await api("post", `/events/${ev.eventId}/holds`, buyer.headers).send({
    seatIds: ev.seatIds.slice(0, n),
  });
  expect(held.status).toBe(201);
  const checkout = (await api("post", `/orders/${held.body.order._id}/checkout`, buyer.headers))
    .body.checkout;
  const payment = rzp.pay(checkout.providerOrderId);
  const delivery = rzp.webhook("payment.captured", { payment });
  const res = await request(server)
    .post("/api/v1/webhooks/razorpay")
    .set(delivery.headers)
    .send(delivery.body);
  expect(res.body.outcome).toBe("PAID");
  return {
    ...ev,
    buyer,
    orderId: held.body.order._id,
    payment,
    providerOrderId: checkout.providerOrderId,
  };
}
async function heldOrder() {
  const ev = await createPublishedEvent(app);
  const buyer = await userWithAuth("user");
  const held = await api("post", `/events/${ev.eventId}/holds`, buyer.headers).send({
    seatIds: ev.seatIds.slice(0, 2),
  });
  return { ...ev, buyer, orderId: held.body.order._id };
}

describe("authorization: admin routes are for current admins only", () => {
  const routes = [
    ["get", "/admin/stats"],
    ["get", "/admin/users"],
    ["patch", `/admin/users/${new mongoose.Types.ObjectId()}/role`],
    ["get", "/admin/applications"],
    ["post", `/admin/applications/${new mongoose.Types.ObjectId()}/approve`],
    ["post", `/admin/applications/${new mongoose.Types.ObjectId()}/reject`],
    ["get", "/admin/orders"],
    ["get", `/admin/orders/${new mongoose.Types.ObjectId()}`],
    ["post", `/admin/orders/${new mongoose.Types.ObjectId()}/release`],
    ["post", `/admin/orders/${new mongoose.Types.ObjectId()}/refund`],
    ["post", `/admin/orders/${new mongoose.Types.ObjectId()}/refund/retry`],
    ["get", "/admin/audit"],
  ];

  it("401 without a token; 403 for users, gate staff, organizers and a demoted admin", async () => {
    const others = await Promise.all(["user", "organizer"].map((r) => userWithAuth(r)));
    const gate = await userWithAuth("user");
    const ev = await createPublishedEvent(app);
    await EventStaff.create({
      eventId: ev.eventId,
      staffId: gate.user._id,
      assignedBy: ev.org.user._id,
    });
    others.push(gate);
    const demoted = await userWithAuth("admin");
    await User.updateOne({ _id: demoted.user._id }, { role: "user" });
    for (const [method, path] of routes) {
      expect((await api(method, path).send(REASON)).status, `${method} ${path}`).toBe(401);
      for (const who of [...others, demoted]) {
        expect(
          (await api(method, path, who.headers).send(REASON)).status,
          `${method} ${path}`,
        ).toBe(403);
      }
    }
    expect(await audits()).toBe(0);
  });

  it("every action needs a written reason", async () => {
    const admin = await userWithAuth("admin");
    const h = await heldOrder();
    for (const body of [{}, { reason: "" }, { reason: "  " }, { reason: "x".repeat(501) }]) {
      expect(
        (await api("post", `/admin/orders/${h.orderId}/release`, admin.headers).send(body)).status,
      ).toBe(400);
    }
    const target = await userWithAuth("user");
    expect(
      (
        await api("patch", `/admin/users/${target.user._id}/role`, admin.headers).send({
          role: "organizer",
        })
      ).status,
    ).toBe(400);
    expect(await audits()).toBe(0);
  });
});

describe("organizer applications", () => {
  const applyAs = (buyer, organization = "Hall of Fame Events") =>
    api("post", "/me/organizer-application", buyer.headers).send({
      organization,
      message: "We run monthly concerts in Pune.",
    });

  it("a buyer applies once at a time; concurrent submits cannot both land", async () => {
    const buyer = await userWithAuth("user");
    const results = await Promise.all([applyAs(buyer), applyAs(buyer), applyAs(buyer)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await OrganizerApplication.countDocuments({ status: "PENDING" })).toBe(1);
    const mine = await api("get", "/me/organizer-application", buyer.headers);
    expect(mine.body.application).toMatchObject({
      status: "PENDING",
      organization: "Hall of Fame Events",
    });
    expect((await applyAs(await userWithAuth("organizer"))).status).toBe(403);
  });

  it("approve: the applicant becomes an organizer, with one audit record", async () => {
    const admin = await userWithAuth("admin");
    const buyer = await userWithAuth("user");
    const id = (await applyAs(buyer)).body.application._id;
    const res = await api("post", `/admin/applications/${id}/approve`, admin.headers).send(REASON);
    expect(res.status).toBe(200);
    expect(res.body.application.status).toBe("APPROVED");
    expect((await User.findById(buyer.user._id).lean()).role).toBe("organizer");
    const log = await AuditLog.findOne({ action: "APPLICATION_APPROVED" }).lean();
    expect(log).toMatchObject({
      targetType: "application",
      reason: REASON.reason,
      details: { from: "user", to: "organizer", removedAssignments: 0 },
    });
    expect(String(log.actorId)).toBe(String(admin.user._id));
    // Deciding again is refused and logs nothing more.
    expect(
      (await api("post", `/admin/applications/${id}/reject`, admin.headers).send(REASON)).status,
    ).toBe(409);
    expect(await audits()).toBe(1);
    // The new organizer can still read their application.
    expect(
      (await api("get", "/me/organizer-application", buyer.headers)).body.application.status,
    ).toBe("APPROVED");
  });

  it("a rejected applicant can apply again; the new application is the one they see", async () => {
    const admin = await userWithAuth("admin");
    const buyer = await userWithAuth("user");
    const first = (await applyAs(buyer)).body.application._id;
    await api("post", `/admin/applications/${first}/reject`, admin.headers).send(REASON);
    const mine = (await api("get", "/me/organizer-application", buyer.headers)).body.application;
    expect(mine).toMatchObject({ status: "REJECTED", decisionReason: REASON.reason });

    const again = await applyAs(buyer, "Second try Events");
    expect(again.status).toBe(201);
    const latest = (await api("get", "/me/organizer-application", buyer.headers)).body.application;
    expect(latest).toMatchObject({ status: "PENDING", organization: "Second try Events" });
    // Still only one pending at a time.
    expect((await applyAs(buyer)).status).toBe(409);
  });

  it("reject leaves the role alone; approving someone who is no longer a user is refused atomically", async () => {
    const admin = await userWithAuth("admin");
    const a = await userWithAuth("user");
    const b = await userWithAuth("user");
    const idA = (await applyAs(a)).body.application._id;
    const idB = (await applyAs(b)).body.application._id;
    expect(
      (await api("post", `/admin/applications/${idA}/reject`, admin.headers).send(REASON)).body
        .application.status,
    ).toBe("REJECTED");
    expect((await User.findById(a.user._id).lean()).role).toBe("user");

    await User.updateOne({ _id: b.user._id }, { role: "organizer" }); // changed meanwhile
    const res = await api("post", `/admin/applications/${idB}/approve`, admin.headers).send(REASON);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_A_USER"); // D12
    expect((await OrganizerApplication.findById(idB).lean()).status).toBe("PENDING"); // rolled back
    expect(await audits({ action: "APPLICATION_APPROVED" })).toBe(0);
    expect(await audits()).toBe(1); // just the rejection
  });

  it("approval removes the applicant's gate assignments in the same transaction (D4)", async () => {
    const admin = await userWithAuth("admin");
    const applicant = await userWithAuth("user");
    const [one, two] = [await createPublishedEvent(app), await createPublishedEvent(app)];
    for (const ev of [one, two]) {
      await EventStaff.create({
        eventId: ev.eventId,
        staffId: applicant.user._id,
        assignedBy: ev.org.user._id,
      });
    }
    const id = (await applyAs(applicant)).body.application._id;

    // A failure after the role change rolls back the role, the assignments and the decision.
    vi.spyOn(AuditLog, "create").mockRejectedValueOnce(new Error("disk full"));
    expect(
      (await api("post", `/admin/applications/${id}/approve`, admin.headers).send(REASON)).status,
    ).toBe(500);
    expect((await User.findById(applicant.user._id).lean()).role).toBe("user");
    expect(await EventStaff.countDocuments({ staffId: applicant.user._id })).toBe(2);
    expect((await OrganizerApplication.findById(id).lean()).status).toBe("PENDING");

    const res = await api("post", `/admin/applications/${id}/approve`, admin.headers).send(REASON);
    expect(res.status).toBe(200);
    expect(await EventStaff.countDocuments({ staffId: applicant.user._id })).toBe(0);
    const log = await AuditLog.findOne({ action: "APPLICATION_APPROVED" }).lean();
    expect(log.details).toMatchObject({ from: "user", to: "organizer", removedAssignments: 2 });
  });

  it("admins search, filter and page through applications", async () => {
    const admin = await userWithAuth("admin");
    for (let i = 0; i < 5; i++) await applyAs(await userWithAuth("user"), `Org number ${i}`);
    const page = await api(
      "get",
      "/admin/applications?status=PENDING&limit=2&page=2",
      admin.headers,
    );
    expect(page.body).toMatchObject({ total: 5, page: 2, limit: 2, pages: 3 });
    expect(page.body.items).toHaveLength(2);
    expect(page.body.items[0].applicant.email).toMatch(/@example.com$/);
    const found = await api("get", "/admin/applications?q=number%203", admin.headers);
    expect(found.body.items.map((a) => a.organization)).toEqual(["Org number 3"]);
    expect((await api("get", "/admin/applications?q=.*", admin.headers)).body.total).toBe(0); // no regex injection
  });
});

describe("users and roles", () => {
  const setRole = (admin, user, role) =>
    api("patch", `/admin/users/${user.user._id}/role`, admin.headers).send({ role, ...REASON });

  it("leaving the user role removes gate assignments, counted in the audit record (D4)", async () => {
    const admin = await userWithAuth("admin");
    const person = await userWithAuth("user");
    const ev = await createPublishedEvent(app);
    await EventStaff.create({
      eventId: ev.eventId,
      staffId: person.user._id,
      assignedBy: ev.org.user._id,
    });

    const res = await setRole(admin, person, "organizer");
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("organizer");
    expect(res.body.removedAssignments).toBe(1);
    expect(await EventStaff.countDocuments({ staffId: person.user._id })).toBe(0);

    const back = await setRole(admin, person, "user");
    expect(back.body.removedAssignments).toBe(0);
    const logs = await AuditLog.find({ action: "ROLE_CHANGED" }).sort({ at: 1 }).lean();
    expect(logs.map((l) => [l.details.from, l.details.to, l.details.removedAssignments])).toEqual([
      ["user", "organizer", 1],
      ["organizer", "user", 0],
    ]);

    // Promotion to admin removes them too.
    const other = await userWithAuth("user");
    await EventStaff.create({
      eventId: ev.eventId,
      staffId: other.user._id,
      assignedBy: ev.org.user._id,
    });
    expect((await setRole(admin, other, "admin")).body.removedAssignments).toBe(1);
    expect(await EventStaff.countDocuments({ staffId: other.user._id })).toBe(0);
  });

  it("only the three roles exist: legacy names are refused", async () => {
    const admin = await userWithAuth("admin");
    const person = await userWithAuth("user");
    for (const role of ["buyer", "staff", "superuser"]) {
      expect((await setRole(admin, person, role)).status, role).toBe(400);
    }
    expect((await api("get", "/admin/users?role=staff", admin.headers)).status).toBe(400);
    expect(await audits()).toBe(0);
  });

  it("refuses your own role, a no-op change and unknown users", async () => {
    const admin = await userWithAuth("admin");
    expect((await setRole(admin, admin, "user")).body.error.code).toBe("OWN_ROLE");
    const person = await userWithAuth("user");
    expect((await setRole(admin, person, "user")).body.error.code).toBe("SAME_ROLE");
    expect(
      (
        await api("patch", "/admin/users/nope/role", admin.headers).send({
          role: "organizer",
          ...REASON,
        })
      ).status,
    ).toBe(404);
    expect(await audits()).toBe(0);
  });

  it("two admins demoting each other at the same moment never leave zero admins", async () => {
    for (let round = 0; round < 5; round++) {
      await clearDb();
      const a = await userWithAuth("admin");
      const b = await userWithAuth("admin");
      const results = await Promise.all([setRole(a, b, "user"), setRole(b, a, "user")]);
      expect(results.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
      expect(await User.countDocuments({ role: "admin" })).toBe(1);
      expect(await audits({ action: "ROLE_CHANGED" })).toBe(1);
    }
  });

  it("a role change that fails part-way changes nothing", async () => {
    const admin = await userWithAuth("admin");
    const person = await userWithAuth("user");
    vi.spyOn(AuditLog, "create").mockRejectedValueOnce(new Error("disk full"));
    expect((await setRole(admin, person, "organizer")).status).toBe(500);
    expect((await User.findById(person.user._id).lean()).role).toBe("user");
  });

  it("search, role filter and pagination", async () => {
    const admin = await userWithAuth("admin");
    await userWithAuth("organizer", "show.runner@example.com");
    for (let i = 0; i < 3; i++) await userWithAuth("user");
    const organizers = await api("get", "/admin/users?role=organizer", admin.headers);
    expect(organizers.body.items.map((u) => u.email)).toEqual(["show.runner@example.com"]);
    expect((await api("get", "/admin/users?q=SHOW.RUNNER", admin.headers)).body.total).toBe(1);
    expect((await api("get", "/admin/users?role=user", admin.headers)).body.total).toBe(3);
    const paged = await api("get", "/admin/users?limit=2", admin.headers);
    expect(paged.body).toMatchObject({ total: 5, pages: 3 });
    expect(JSON.stringify(paged.body)).not.toContain("passwordHash");
    expect((await api("get", "/admin/users?limit=1000", admin.headers)).status).toBe(400);
  });
});

describe("support actions on orders", () => {
  it("release a stuck hold: seats freed, buyer's order CANCELLED, one audit record", async () => {
    const admin = await userWithAuth("admin");
    const h = await heldOrder();
    const res = await api("post", `/admin/orders/${h.orderId}/release`, admin.headers).send(REASON);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("CANCELLED");
    expect(await SeatHold.countDocuments({ orderId: h.orderId })).toBe(0);
    expect(await audits({ action: "HOLD_RELEASED", targetId: h.orderId })).toBe(1);
    const again = await api("post", `/admin/orders/${h.orderId}/release`, admin.headers).send(
      REASON,
    );
    expect(again.body.error.code).toBe("ORDER_NOT_ON_HOLD");
    expect(await audits()).toBe(1);
  });

  it("whole-order refund: tickets cancelled, seats back on sale, refunded once through the outbox", async () => {
    const admin = await userWithAuth("admin");
    const p = await paidOrder(2);
    const res = await api("post", `/admin/orders/${p.orderId}/refund`, admin.headers).send(REASON);
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      status: "REFUNDED",
      refund: {
        reason: "SUPPORT",
        status: "PENDING",
        providerPaymentId: p.payment.id,
        amountCents: p.payment.amount,
      },
    });
    const tickets = await Ticket.find({ orderId: p.orderId }).lean();
    expect(tickets.every((t) => t.status === "CANCELLED" && !t.isLive)).toBe(true);
    const seats = (await api("get", `/events/${p.eventId}/seats`)).body.seats;
    expect(
      seats.filter((s) => p.seatIds.slice(0, 2).includes(s.seatId)).map((s) => s.status),
    ).toEqual(["available", "available"]);
    expect((await PurchaseCount.findOne({ userId: p.buyer.user._id }).lean()).tickets).toBe(0);
    expect(await audits({ action: "ORDER_REFUNDED" })).toBe(1);

    await runOutbox();
    expect(rzp.refunds.get(p.payment.id)).toHaveLength(1);
    expect((await Order.findById(p.orderId).lean()).refund.status).toBe("SUCCEEDED");
    expect(sent.find((m) => /Refund/.test(m.subject)).text).toMatch(/was cancelled/);
    // The old QR code is dead at the gate.
    await createStaff(p);

    const again = await api("post", `/admin/orders/${p.orderId}/refund`, admin.headers).send(
      REASON,
    );
    expect(again.body.error.code).toBe("ORDER_NOT_REFUNDABLE");
    await runOutbox();
    expect(rzp.refunds.get(p.payment.id)).toHaveLength(1);
    expect(await audits()).toBe(1);
  });
  async function createStaff(p) {
    const staff = await userWithAuth("user");
    await EventStaff.create({
      eventId: p.eventId,
      staffId: staff.user._id,
      assignedBy: p.org.user._id,
    });
    const tickets = await Ticket.find({ orderId: p.orderId }).lean();
    const scan = await api("post", "/scan", staff.headers).send({
      eventId: p.eventId,
      payload: qrPayloadFor(tickets[0]._id, env),
    });
    expect(scan.body).toMatchObject({ result: "INVALID", reason: "CANCELLED" });
  }

  it("refused once a ticket was scanned; only PAID orders; nothing changes", async () => {
    const admin = await userWithAuth("admin");
    const p = await paidOrder(2);
    await Ticket.updateOne({ orderId: p.orderId }, { status: "USED", usedAt: new Date() });
    const res = await api("post", `/admin/orders/${p.orderId}/refund`, admin.headers).send(REASON);
    expect(res.body.error.code).toBe("TICKET_USED");
    expect((await Order.findById(p.orderId).lean()).status).toBe("PAID");
    expect(await Ticket.countDocuments({ orderId: p.orderId, isLive: true })).toBe(2);
    const h = await heldOrder();
    expect(
      (await api("post", `/admin/orders/${h.orderId}/refund`, admin.headers).send(REASON)).body
        .error.code,
    ).toBe("ORDER_NOT_REFUNDABLE");
    expect(await OutboxJob.countDocuments({ type: "refund" })).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("two admins refunding the same order at once: one refund, one audit record", async () => {
    const [a, b] = await Promise.all([userWithAuth("admin"), userWithAuth("admin")]);
    const p = await paidOrder(2);
    const results = await Promise.all([
      api("post", `/admin/orders/${p.orderId}/refund`, a.headers).send(REASON),
      api("post", `/admin/orders/${p.orderId}/refund`, b.headers).send(REASON),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await OutboxJob.countDocuments({ type: "refund" })).toBe(1);
    expect(await audits({ action: "ORDER_REFUNDED" })).toBe(1);
    await runOutbox();
    expect(rzp.refunds.get(p.payment.id)).toHaveLength(1);
  });

  it("a refund racing a gate scan: either scanned and refused, or refunded and the scan INVALID", async () => {
    const admin = await userWithAuth("admin");
    const outcomes = new Set();
    for (let round = 0; round < 6; round++) {
      const p = await paidOrder(1, await createPublishedEvent(app));
      const staff = await userWithAuth("user");
      await EventStaff.create({
        eventId: p.eventId,
        staffId: staff.user._id,
        assignedBy: p.org.user._id,
      });
      const ticket = await Ticket.findOne({ orderId: p.orderId }).lean();
      const [refund, scan] = await Promise.all([
        api("post", `/admin/orders/${p.orderId}/refund`, admin.headers).send(REASON),
        api("post", "/scan", staff.headers).send({
          eventId: p.eventId,
          payload: qrPayloadFor(ticket._id, env),
        }),
      ]);
      const order = await Order.findById(p.orderId).lean();
      const after = await Ticket.findById(ticket._id).lean();
      if (scan.body.result === "VALID") {
        expect(refund.body.error.code).toBe("TICKET_USED");
        expect(order.status).toBe("PAID");
        expect(after.status).toBe("USED");
        outcomes.add("scanned first");
      } else {
        expect(refund.status).toBe(200);
        expect(scan.body).toMatchObject({ result: "INVALID", reason: "CANCELLED" });
        expect(order.status).toBe("REFUNDED");
        expect(after.status).toBe("CANCELLED");
        outcomes.add("refunded first");
      }
    }
    expect(outcomes.size).toBeGreaterThan(0);
  });

  it("a failed refund can be retried; it still refunds exactly once", async () => {
    const admin = await userWithAuth("admin");
    const p = await paidOrder(1);
    await api("post", `/admin/orders/${p.orderId}/refund`, admin.headers).send(REASON);
    // Razorpay took the refund, but the worker died before recording it, and the job later failed.
    await runOutbox();
    await OutboxJob.updateOne({ type: "refund" }, { status: "FAILED", lastError: "timeout" });
    await Order.updateOne({ _id: p.orderId }, { "refund.status": "FAILED" });

    const res = await api("post", `/admin/orders/${p.orderId}/refund/retry`, admin.headers).send(
      REASON,
    );
    expect(res.status).toBe(200);
    expect(res.body.order.refund.status).toBe("PENDING");
    expect(await OutboxJob.findOne({ type: "refund" }).lean()).toMatchObject({
      status: "PENDING",
      attempts: 0,
    });
    await runOutbox();
    expect(rzp.refunds.get(p.payment.id)).toHaveLength(1); // reused, not created again
    expect((await Order.findById(p.orderId).lean()).refund.status).toBe("SUCCEEDED");
    const log = await AuditLog.findOne({ action: "REFUND_RETRIED" }).lean();
    expect(log.details).toMatchObject({ paymentId: p.payment.id, previousError: "timeout" });
    expect(
      (await api("post", `/admin/orders/${p.orderId}/refund/retry`, admin.headers).send(REASON))
        .body.error.code,
    ).toBe("REFUND_NOT_FAILED");
  });

  it("order search by id, email, Razorpay ids; filters; pagination; full detail", async () => {
    const admin = await userWithAuth("admin");
    const p = await paidOrder(2);
    await heldOrder();
    const get = (qs) => api("get", `/admin/orders?${qs}`, admin.headers);
    for (const q of [p.orderId, p.buyer.user.email, p.providerOrderId, p.payment.id]) {
      const res = await get(`q=${encodeURIComponent(q)}`);
      expect(
        res.body.items.map((o) => o._id),
        q,
      ).toEqual([p.orderId]);
    }
    expect((await get("status=PENDING")).body.total).toBe(1);
    expect((await get("status=PAID")).body.items[0].buyer.email).toBe(p.buyer.user.email);
    expect((await get("limit=1")).body).toMatchObject({ total: 2, pages: 2 });
    await api("post", `/admin/orders/${p.orderId}/refund`, admin.headers).send(REASON);
    expect((await get("refundStatus=PENDING")).body.items.map((o) => o._id)).toEqual([p.orderId]);

    const detail = (await api("get", `/admin/orders/${p.orderId}`, admin.headers)).body;
    expect(detail.buyer.email).toBe(p.buyer.user.email);
    expect(detail.tickets).toHaveLength(2);
    expect(detail.webhooks.map((w) => w.event)).toEqual(["payment.captured"]);
    expect(detail.jobs.map((j) => j.type).sort()).toEqual([
      "email",
      "email",
      "reconcile",
      "refund",
    ]);
    expect(detail.audit.map((a) => a.action)).toEqual(["ORDER_REFUNDED"]);
    expect(detail.audit[0].actor.email).toBe(admin.user.email);
    expect((await api("get", "/admin/orders/not-an-id", admin.headers)).status).toBe(404);
  });
});

describe("audit log and stats", () => {
  it("lists every action, newest first, filterable and paged; stats add up", async () => {
    const [a, b] = await Promise.all([userWithAuth("admin"), userWithAuth("admin")]);
    const person = await userWithAuth("user");
    await api("patch", `/admin/users/${person.user._id}/role`, a.headers).send({
      role: "organizer",
      ...REASON,
    });
    const h = await heldOrder();
    await api("post", `/admin/orders/${h.orderId}/release`, b.headers).send(REASON);
    const p = await paidOrder(1);
    await api("post", `/admin/orders/${p.orderId}/refund`, b.headers).send(REASON);

    const all = (await api("get", "/admin/audit", a.headers)).body;
    expect(all.total).toBe(3);
    expect(all.items.map((x) => x.action)).toEqual([
      "ORDER_REFUNDED",
      "HOLD_RELEASED",
      "ROLE_CHANGED",
    ]);
    expect(all.items.every((x) => x.reason === REASON.reason && x.actor.email && x.at)).toBe(true);
    const byActor = (await api("get", `/admin/audit?actorId=${b.user._id}`, a.headers)).body;
    expect(byActor.total).toBe(2);
    const byTarget = (
      await api("get", `/admin/audit?targetType=order&targetId=${h.orderId}`, a.headers)
    ).body;
    expect(byTarget.items.map((x) => x.action)).toEqual(["HOLD_RELEASED"]);
    const future = new Date(Date.now() + 60_000).toISOString();
    expect((await api("get", `/admin/audit?from=${future}`, a.headers)).body.total).toBe(0);
    expect(
      (await api("get", "/admin/audit?action=ROLE_CHANGED&limit=1", a.headers)).body.pages,
    ).toBe(1);

    const { stats } = (await api("get", "/admin/stats", a.headers)).body;
    expect(stats.usersByRole.admin).toBe(2);
    expect(stats.ordersByStatus).toMatchObject({ CANCELLED: 1, REFUNDED: 1 });
    expect(stats.revenueCents).toBe(0); // the only paid order was refunded
    expect(stats.liveTickets).toBe(0);
  });
});
