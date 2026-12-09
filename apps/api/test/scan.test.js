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
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { ScanLog } from "../src/modules/scan/scanLog.model.js";
import { Event } from "../src/modules/events/event.model.js";
import { User } from "../src/modules/auth/user.model.js";
import { EventStaff } from "../src/modules/staff/eventStaff.model.js";
import { qrPayloadFor } from "../src/modules/tickets/tickets.service.js";
import { signTicketPayload } from "../src/lib/hmac.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const api = (method, path, headers, target = app) =>
  request(target)[method](`/api/v1${path}`).set(headers);
const scan = (staff, eventId, payload, target) =>
  api("post", "/scan", staff.headers, target).send({ eventId, payload });

/** A published event, a staff member on its list, and live tickets on its first `n` seats. */
async function gate(n = 1) {
  const ev = await createPublishedEvent(app);
  const staff = await userWithAuth("user");
  await assign(ev, staff);
  const buyer = await userWithAuth("user");
  const tickets = [];
  for (const seatId of ev.seatIds.slice(0, n)) {
    tickets.push(
      await Ticket.create({
        orderId: new mongoose.Types.ObjectId(),
        eventId: ev.eventId,
        seatId,
        userId: buyer.user._id,
      }),
    );
  }
  const qr = (t) => qrPayloadFor(t._id, env);
  return { ...ev, staff, buyer, tickets, qr };
}
const assign = async (ev, staff) => {
  const res = await api("post", `/events/${ev.eventId}/staff`, ev.org.headers).send({
    email: staff.user.email,
  });
  expect(res.status).toBe(201);
};
const ticketDoc = (id) => Ticket.findById(id).lean();

describe("scanning a ticket", () => {
  it("first scan VALID with the seat (never the buyer), second scan ALREADY_USED", async () => {
    const g = await gate();
    const first = await scan(g.staff, g.eventId, g.qr(g.tickets[0]));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      result: "VALID",
      reason: null,
      ticket: { seat: { rowLabel: "A", seatNumber: 1 }, section: { name: "Gold" } },
    });
    const shown = JSON.stringify(first.body);
    expect(shown).not.toContain(g.buyer.user.email);
    expect(shown).not.toContain(String(g.buyer.user._id));

    const t = await ticketDoc(g.tickets[0]._id);
    expect(t.status).toBe("USED");
    expect(t.usedAt).toBeInstanceOf(Date);

    const second = await scan(g.staff, g.eventId, g.qr(g.tickets[0]));
    expect(second.body.result).toBe("ALREADY_USED");
    expect(Date.parse(second.body.ticket.usedAt)).toBe(t.usedAt.getTime());

    const logs = await ScanLog.find().sort({ scannedAt: 1 }).lean();
    expect(logs.map((l) => l.result)).toEqual(["VALID", "ALREADY_USED"]);
    expect(logs.every((l) => String(l.ticketId) === String(g.tickets[0]._id))).toBe(true);
    expect(logs.every((l) => String(l.staffId) === String(g.staff.user._id))).toBe(true);
  });

  it("ten simultaneous scans of one ticket: exactly one VALID, every scan logged", async () => {
    const g = await gate();
    const other = await userWithAuth("user");
    await assign(g, other); // two gates, same ticket, same moment
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        scan(i % 2 ? other : g.staff, g.eventId, g.qr(g.tickets[0])),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    const counts = results.reduce(
      (m, r) => ({ ...m, [r.body.result]: (m[r.body.result] ?? 0) + 1 }),
      {},
    );
    expect(counts).toEqual({ VALID: 1, ALREADY_USED: 9 });
    expect(await ScanLog.countDocuments({ ticketId: g.tickets[0]._id })).toBe(10);
    expect(await ScanLog.countDocuments({ result: "VALID" })).toBe(1);
  });

  it("gate staff of another event get WRONG_EVENT (logged) and the ticket stays valid", async () => {
    const g = await gate();
    const elsewhere = await gate(0); // its staff member works a different event
    const res = await scan(elsewhere.staff, g.eventId, g.qr(g.tickets[0]));
    expect(res.body).toEqual({ result: "WRONG_EVENT", reason: "NOT_ASSIGNED", ticket: null });
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
    expect(await ScanLog.countDocuments({ result: "WRONG_EVENT" })).toBe(1);
  });

  it("a user with no gate assignment is refused with 403 and nothing is logged (D5)", async () => {
    const g = await gate();
    const stranger = await userWithAuth("user");
    const res = await scan(stranger, g.eventId, g.qr(g.tickets[0]));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
    expect(await ScanLog.countDocuments()).toBe(0);
  });

  it("a ticket for another event is WRONG_EVENT, even for staff working both events", async () => {
    const friday = await gate();
    const saturday = await gate();
    await assign(friday, saturday.staff); // Saturday's staff member also works Friday's gate
    const res = await scan(saturday.staff, friday.eventId, saturday.qr(saturday.tickets[0]));
    expect(res.body).toEqual({ result: "WRONG_EVENT", reason: "OTHER_EVENT", ticket: null });
    expect((await ticketDoc(saturday.tickets[0]._id)).status).toBe("VALID");
    // ...and the same ticket is fine at its own gate.
    expect(
      (await scan(saturday.staff, saturday.eventId, saturday.qr(saturday.tickets[0]))).body.result,
    ).toBe("VALID");
  });

  it("forged, edited or foreign codes are INVALID and log no ticket", async () => {
    const g = await gate();
    const genuine = g.qr(g.tickets[0]);
    const id = String(g.tickets[0]._id);
    const editedId = `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}${genuine.slice(24)}`;
    const codes = [
      "hello world",
      `${id}.not-a-signature`,
      editedId, // another id with this ticket's signature
      signTicketPayload(id, "some-other-secret-some-other-secret-1234"), // signed elsewhere
      `${genuine}x`,
    ];
    for (const code of codes) {
      const res = await scan(g.staff, g.eventId, code);
      expect(res.body).toEqual({ result: "INVALID", reason: "BAD_CODE", ticket: null });
    }
    expect((await ticketDoc(id)).status).toBe("VALID");
    const logs = await ScanLog.find().lean();
    expect(logs).toHaveLength(codes.length);
    expect(logs.every((l) => l.ticketId === null && l.reason === "BAD_CODE")).toBe(true);
  });

  it("a genuine code for a ticket that does not exist, and a cancelled ticket, are INVALID", async () => {
    const g = await gate(2);
    const ghost = qrPayloadFor(new mongoose.Types.ObjectId(), env);
    expect((await scan(g.staff, g.eventId, ghost)).body).toMatchObject({
      result: "INVALID",
      reason: "UNKNOWN_TICKET",
    });
    await Ticket.updateOne({ _id: g.tickets[1]._id }, { status: "CANCELLED", isLive: false });
    expect((await scan(g.staff, g.eventId, g.qr(g.tickets[1]))).body).toMatchObject({
      result: "INVALID",
      reason: "CANCELLED",
    });
    expect((await ticketDoc(g.tickets[1]._id)).status).toBe("CANCELLED");
  });

  it("only gate staff may scan; bad input is a 400", async () => {
    const g = await gate();
    for (const role of ["user", "organizer", "admin"]) {
      const res = await scan(await userWithAuth(role), g.eventId, g.qr(g.tickets[0]));
      expect(res.status).toBe(403);
    }
    expect((await request(app).post("/api/v1/scan").send({})).status).toBe(401);
    expect((await scan(g.staff, "not-an-id", g.qr(g.tickets[0]))).status).toBe(400);
    expect((await scan(g.staff, g.eventId, { $ne: null })).status).toBe(400);
    expect((await scan(g.staff, g.eventId, "x".repeat(201))).status).toBe(400);
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
    expect(await ScanLog.countDocuments()).toBe(0);
  });

  it("atomic: if the scan cannot be logged, the ticket is not marked used", async () => {
    const g = await gate();
    vi.spyOn(ScanLog, "create").mockRejectedValueOnce(new Error("disk full"));
    const failed = await scan(g.staff, g.eventId, g.qr(g.tickets[0]));
    expect(failed.status).toBe(500);
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
    expect(await ScanLog.countDocuments()).toBe(0);
    // Scanning again works normally.
    expect((await scan(g.staff, g.eventId, g.qr(g.tickets[0]))).body.result).toBe("VALID");
  });

  it("is rate-limited per staff member", async () => {
    const limited = buildApp({ env: { RATE_LIMIT_SCANS_PER_STAFF: "2" } });
    const g = await gate(1);
    const code = g.qr(g.tickets[0]);
    expect((await scan(g.staff, g.eventId, code, limited)).status).toBe(200);
    expect((await scan(g.staff, g.eventId, code, limited)).status).toBe(200);
    const third = await scan(g.staff, g.eventId, code, limited);
    expect(third.status).toBe(429);
    expect(third.headers["retry-after"]).toBeDefined();
  });

  it("unsuccessful attempts count towards the limit too (forged codes cannot be tried freely)", async () => {
    const limited = buildApp({ env: { RATE_LIMIT_SCANS_PER_STAFF: "3" } });
    const g = await gate(1);
    const answers = [];
    for (const code of ["forged-1", "forged-2", "not even close"]) {
      answers.push((await scan(g.staff, g.eventId, code, limited)).body.result);
    }
    expect(answers).toEqual(["INVALID", "INVALID", "INVALID"]);
    // The limit is used up by the failures: even a genuine ticket now waits.
    expect((await scan(g.staff, g.eventId, g.qr(g.tickets[0]), limited)).status).toBe(429);
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
  });
});

describe("scan history", () => {
  it("shows a staff member only their own scans, newest first, with pages and an event filter", async () => {
    const g = await gate(3);
    const other = await gate(1);
    await assign(other, g.staff);
    for (const t of g.tickets) await scan(g.staff, g.eventId, g.qr(t));
    await scan(g.staff, other.eventId, other.qr(other.tickets[0]));
    await scan(other.staff, other.eventId, other.qr(other.tickets[0])); // someone else's scan

    const all = await api("get", "/me/scans?limit=3", g.staff.headers);
    expect(all.status).toBe(200);
    expect(all.body.scans).toHaveLength(3);
    expect(all.body.hasMore).toBe(true);
    const times = all.body.scans.map((s) => Date.parse(s.scannedAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const page2 = await api("get", "/me/scans?limit=3&page=2", g.staff.headers);
    expect(page2.body.scans).toHaveLength(1);
    expect(page2.body.hasMore).toBe(false);

    const filtered = await api("get", `/me/scans?eventId=${g.eventId}`, g.staff.headers);
    expect(filtered.body.scans).toHaveLength(3);
    expect(filtered.body.scans.every((s) => s.result === "VALID" && s.seat)).toBe(true);

    expect((await api("get", "/me/scans", other.staff.headers)).body.scans).toHaveLength(1);
    expect((await api("get", "/me/scans?limit=999", g.staff.headers)).status).toBe(400);
    expect((await api("get", "/me/scans", (await userWithAuth("user")).headers)).status).toBe(403);
  });
});

describe("event-specific gate access (Upgrade U1: D1, D2, D5)", () => {
  const me = (who) => api("get", "/me", who.headers);
  const myGates = (who) => api("get", "/me/assignments", who.headers);

  it("GET /me says how many events the account can work the gate for", async () => {
    const g = await gate(0);
    const second = await gate(0);
    await assign(second, g.staff);
    expect((await me(g.staff)).body.user).toMatchObject({ role: "user", gate: { events: 2 } });
    expect((await me(await userWithAuth("user"))).body.user.gate).toEqual({ events: 0 });
    expect((await me(g.org)).body.user.gate).toEqual({ events: 0 });
  });

  it("a removed assignment stops working at once, on the next request", async () => {
    const g = await gate(2);
    expect((await scan(g.staff, g.eventId, g.qr(g.tickets[0]))).body.result).toBe("VALID");
    const removed = await api(
      "delete",
      `/events/${g.eventId}/staff/${g.staff.user._id}`,
      g.org.headers,
    );
    expect(removed.status).toBe(204);
    // The same access token, still within its 15 minutes.
    const res = await scan(g.staff, g.eventId, g.qr(g.tickets[1]));
    expect(res.status).toBe(403);
    expect((await api("get", "/me/scans", g.staff.headers)).status).toBe(403);
    expect((await myGates(g.staff)).body.events).toEqual([]);
    expect((await me(g.staff)).body.user.gate).toEqual({ events: 0 });
    expect((await ticketDoc(g.tickets[1]._id)).status).toBe("VALID");
    expect(await ScanLog.countDocuments()).toBe(1); // only the scan made while assigned
  });

  it("an assignment to a cancelled event is not active (D2)", async () => {
    const g = await gate(1);
    const other = await gate(1);
    await assign(other, g.staff);
    await Event.updateOne({ _id: g.eventId }, { $set: { status: "cancelled" } });

    // Still assigned elsewhere, so gate access remains, but not for the cancelled event.
    const res = await scan(g.staff, g.eventId, g.qr(g.tickets[0]));
    expect(res.body).toEqual({ result: "WRONG_EVENT", reason: "NOT_ASSIGNED", ticket: null });
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
    expect((await myGates(g.staff)).body.events.map((e) => e._id)).toEqual([other.eventId]);
    expect((await me(g.staff)).body.user.gate).toEqual({ events: 1 });

    // Only assigned to the cancelled event: no gate access at all.
    await Event.updateOne({ _id: other.eventId }, { $set: { status: "cancelled" } });
    expect((await scan(g.staff, other.eventId, other.qr(other.tickets[0]))).status).toBe(403);
  });

  it("an account that is no longer a user has no gate access, even with a leftover assignment", async () => {
    // As if an organizer added the assignment at the same moment as the promotion removed it (D4):
    // the role is read from the database, not from the still-valid access token.
    const g = await gate(1);
    await User.updateOne({ _id: g.staff.user._id }, { $set: { role: "organizer" } });
    expect(await EventStaff.countDocuments({ staffId: g.staff.user._id })).toBe(1);
    expect((await scan(g.staff, g.eventId, g.qr(g.tickets[0]))).status).toBe(403);
    expect((await api("get", "/me/scans", g.staff.headers)).status).toBe(403);
    expect((await ticketDoc(g.tickets[0]._id)).status).toBe("VALID");
  });

  it("scan history lists only events the user can still work the gate for (D5)", async () => {
    const g = await gate(1);
    const other = await gate(1);
    await assign(other, g.staff);
    await scan(g.staff, g.eventId, g.qr(g.tickets[0]));
    await scan(g.staff, other.eventId, other.qr(other.tickets[0]));
    expect((await api("get", "/me/scans", g.staff.headers)).body.scans).toHaveLength(2);

    await api("delete", `/events/${other.eventId}/staff/${g.staff.user._id}`, other.org.headers);
    const now = (await api("get", "/me/scans", g.staff.headers)).body.scans;
    expect(now.map((s) => s.eventId)).toEqual([g.eventId]);
    const filtered = await api("get", `/me/scans?eventId=${other.eventId}`, g.staff.headers);
    expect(filtered.status).toBe(200);
    expect(filtered.body).toEqual({ page: 1, hasMore: false, scans: [] });
    // The rows themselves are kept (the scan log is a record).
    expect(await ScanLog.countDocuments({ staffId: g.staff.user._id })).toBe(2);
  });

  it("organizers and admins are refused, even for their own event", async () => {
    const g = await gate(1);
    const admin = await userWithAuth("admin");
    for (const who of [g.org, admin]) {
      expect((await scan(who, g.eventId, g.qr(g.tickets[0]))).status).toBe(403);
      expect((await myGates(who)).status).toBe(403);
    }
    expect(await ScanLog.countDocuments()).toBe(0);
  });
});
