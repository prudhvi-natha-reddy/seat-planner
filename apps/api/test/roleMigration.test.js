import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  openSession,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { User } from "../src/modules/auth/user.model.js";
import { EventStaff } from "../src/modules/staff/eventStaff.model.js";
import { AuditLog } from "../src/modules/admin/auditLog.model.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { OrganizerApplication } from "../src/modules/applications/organizerApplication.model.js";
import {
  RoleMigration,
  legacyRoleCount,
  planRoleMigration,
  applyRoleMigration,
  rollbackRoleMigration,
  migrateAccount,
} from "../src/modules/auth/roleMigration.js";
import { parseMode } from "../src/scripts/migrate-roles.js";

// Upgrade U1 (D6, agreed 2026-12-09): buyer and staff become user, recorded per account for rollback.

const { ObjectId } = mongoose.Types;
let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

/** An account as the pre-U1 code stored it (the current schema refuses legacy roles on save). */
async function legacyAccount(role, email = `${role}-${new ObjectId()}@example.com`) {
  const _id = new ObjectId();
  const now = new Date();
  await User.collection.insertOne({
    _id,
    email,
    name: role,
    role,
    passwordHash: "unused",
    createdAt: now,
    updatedAt: now,
  });
  return { _id, email, role };
}

const roleOf = async (id) => (await User.findById(id, { role: 1 }).lean()).role;
/** Every document of the collections the migration must not touch, for before/after comparison. */
const untouched = async () => ({
  eventstaffs: await EventStaff.find().sort({ _id: 1 }).lean(),
  orders: await Order.find().sort({ _id: 1 }).lean(),
  tickets: await Ticket.find().sort({ _id: 1 }).lean(),
  auditlogs: await AuditLog.find().sort({ _id: 1 }).lean(),
  applications: await OrganizerApplication.find().sort({ _id: 1 }).lean(),
});

/** A pre-U1 database: buyers, gate staff with and without assignments, an organizer, an admin. */
async function legacyDatabase() {
  const ev = await createPublishedEvent(app);
  const buyers = [await legacyAccount("buyer"), await legacyAccount("buyer")];
  const assigned = await legacyAccount("staff");
  const idle = await legacyAccount("staff");
  await EventStaff.create({
    eventId: ev.eventId,
    staffId: assigned._id,
    assignedBy: ev.org.user._id,
  });
  const admin = await userWithAuth("admin");
  await AuditLog.create({
    actorId: admin.user._id,
    action: "ROLE_CHANGED",
    targetType: "user",
    targetId: assigned._id,
    reason: "Gate team",
    details: { from: "buyer", to: "staff" },
    at: new Date(),
  });
  await OrganizerApplication.create({
    userId: buyers[0]._id,
    organization: "Hall Co",
    message: "We run a hall downtown",
  });
  await Order.collection.insertOne({
    userId: buyers[1]._id,
    eventId: new ObjectId(ev.eventId),
    items: [],
    totalCents: 0,
    status: "PAID",
  });
  await Ticket.collection.insertOne({
    orderId: new ObjectId(),
    eventId: new ObjectId(ev.eventId),
    seatId: new ObjectId(ev.seatIds[0]),
    userId: buyers[1]._id,
    status: "VALID",
    isLive: true,
  });
  return { ev, buyers, assigned, idle, admin, organizer: ev.org };
}

describe("dry run", () => {
  it("reports what would change and writes nothing", async () => {
    const db = await legacyDatabase();
    const usersBefore = await User.find().sort({ _id: 1 }).lean();
    const othersBefore = await untouched();

    const plan = await planRoleMigration();
    expect(plan).toEqual({
      byRole: { buyer: 2, staff: 2, organizer: 1, admin: 1 },
      willChange: { buyer: 2, staff: 2 },
      staffWithAssignments: 1,
      staffWithoutAssignments: 1,
      assignments: 1,
      pendingApplications: 1,
      alreadyRecorded: 0,
    });
    expect(await legacyRoleCount()).toBe(4);
    expect(await User.find().sort({ _id: 1 }).lean()).toEqual(usersBefore);
    expect(await untouched()).toEqual(othersBefore);
    expect(await RoleMigration.countDocuments()).toBe(0);
    expect(db.organizer).toBeTruthy();
  });

  it("the script defaults to a dry run and refuses anything else", () => {
    expect(parseMode([])).toBe("dry-run");
    expect(parseMode(["--dry-run"])).toBe("dry-run");
    expect(parseMode(["--apply"])).toBe("apply");
    expect(parseMode(["--rollback"])).toBe("rollback");
    for (const bad of [["--aply"], ["apply"], ["--apply", "--rollback"], ["--force"]]) {
      expect(parseMode(bad), bad.join(" ")).toBeNull();
    }
  });
});

describe("apply", () => {
  it("buyer and staff become user, one record each; everything else is left exactly as it was", async () => {
    const db = await legacyDatabase();
    const othersBefore = await untouched();
    const at = new Date("2026-12-09T10:00:00Z");

    expect(await applyRoleMigration({ now: at })).toEqual({
      migrated: 4,
      byFrom: { buyer: 2, staff: 2 },
    });
    for (const a of [...db.buyers, db.assigned, db.idle]) expect(await roleOf(a._id)).toBe("user");
    expect(await roleOf(db.organizer.user._id)).toBe("organizer");
    expect(await roleOf(db.admin.user._id)).toBe("admin");
    expect(await legacyRoleCount()).toBe(0);

    const records = await RoleMigration.find().sort({ _id: 1 }).lean();
    expect(records).toEqual(
      [...db.buyers, db.assigned, db.idle]
        .sort((a, b) => String(a._id).localeCompare(String(b._id)))
        .map((a) => ({ _id: a._id, from: a.role, to: "user", at })),
    );
    // Assignments, orders, tickets, the audit log (with its legacy names) and applications.
    expect(await untouched()).toEqual(othersBefore);
  });

  it("running it again changes nothing", async () => {
    await legacyDatabase();
    await applyRoleMigration();
    const records = await RoleMigration.find().sort({ _id: 1 }).lean();
    const users = await User.find().sort({ _id: 1 }).lean();
    expect(await applyRoleMigration()).toEqual({ migrated: 0, byFrom: { buyer: 0, staff: 0 } });
    expect(await RoleMigration.find().sort({ _id: 1 }).lean()).toEqual(records);
    expect(await User.find().sort({ _id: 1 }).lean()).toEqual(users);
  });

  it("two runs at once change each account exactly once", async () => {
    const accounts = [];
    for (let i = 0; i < 12; i++) accounts.push(await legacyAccount(i % 3 ? "buyer" : "staff"));
    const [a, b] = await Promise.all([
      applyRoleMigration({ batchSize: 5 }),
      applyRoleMigration({ batchSize: 5 }),
    ]);
    expect(a.migrated + b.migrated).toBe(12);
    expect(a.byFrom.staff + b.byFrom.staff).toBe(4);
    expect(await RoleMigration.countDocuments()).toBe(12);
    expect(await legacyRoleCount()).toBe(0);
  });

  it("an account whose role an admin changed during the run is left alone", async () => {
    const buyer = await legacyAccount("buyer");
    // The run read it as a buyer; an admin promoted it before its transaction ran.
    await User.collection.updateOne({ _id: buyer._id }, { $set: { role: "organizer" } });
    expect(await migrateAccount(buyer._id, "buyer")).toBe(false);
    expect(await roleOf(buyer._id)).toBe("organizer");
    expect(await RoleMigration.countDocuments()).toBe(0);
    // And with the role as read, the same call changes it and records it.
    const other = await legacyAccount("staff");
    expect(await migrateAccount(other._id, "staff")).toBe(true);
    expect(await roleOf(other._id)).toBe("user");
    expect(await RoleMigration.countDocuments()).toBe(1);
  });

  it("a migrated gate staff member keeps their gate access, with no new assignment", async () => {
    const db = await legacyDatabase();
    await applyRoleMigration();
    const { headers } = await openSession({ _id: db.assigned._id, role: "user" });
    const mine = await request(app).get("/api/v1/me/assignments").set(headers);
    expect(mine.body.events.map((e) => e._id)).toEqual([db.ev.eventId]);
    const me = await request(app).get("/api/v1/me").set(headers);
    expect(me.body.user).toMatchObject({ role: "user", gate: { events: 1 } });
    // The staff member who had no assignment has no gate access.
    const idle = await openSession({ _id: db.idle._id, role: "user" });
    expect((await request(app).get("/api/v1/me").set(idle.headers)).body.user.gate).toEqual({
      events: 0,
    });
  });

  it("an access token issued before the migration (role buyer) still works for a user route", async () => {
    const ev = await createPublishedEvent(app);
    const buyer = await legacyAccount("buyer");
    const { headers } = await openSession({ _id: buyer._id, role: "buyer" });
    await applyRoleMigration();
    const res = await request(app)
      .post(`/api/v1/events/${ev.eventId}/holds`)
      .set(headers)
      .send({ seatIds: [ev.seatIds[0]] });
    expect(res.status).toBe(201);
  });
});

describe("rollback", () => {
  it("restores the old roles, lists what changed since, and turns new accounts into buyers", async () => {
    const db = await legacyDatabase();
    await applyRoleMigration();
    // After the migration: one account was promoted, one new account signed up, and a user who
    // was a buyer was given gate access to the event.
    await User.updateOne({ _id: db.buyers[0]._id }, { $set: { role: "organizer" } });
    const newcomer = await userWithAuth("user");
    await EventStaff.create({
      eventId: db.ev.eventId,
      staffId: db.buyers[1]._id,
      assignedBy: db.ev.org.user._id,
    });

    const result = await rollbackRoleMigration();
    expect(result.restored).toBe(3);
    expect(result.newAccountsToBuyer).toBe(1);
    expect(result.changedSince).toEqual([String(db.buyers[0]._id)]);
    expect(result.assignmentsHeldByNonStaff).toEqual([
      { eventId: db.ev.eventId, userId: String(db.buyers[1]._id) },
    ]);

    expect(await roleOf(db.buyers[0]._id)).toBe("organizer"); // left alone
    expect(await roleOf(db.buyers[1]._id)).toBe("buyer");
    expect(await roleOf(db.assigned._id)).toBe("staff");
    expect(await roleOf(db.idle._id)).toBe("staff");
    expect(await roleOf(newcomer.user._id)).toBe("buyer");
    expect(await roleOf(db.organizer.user._id)).toBe("organizer");
    expect(await roleOf(db.admin.user._id)).toBe("admin");
    // Only the record of the account left alone remains.
    expect((await RoleMigration.find().lean()).map((r) => String(r._id))).toEqual([
      String(db.buyers[0]._id),
    ]);
    // Assignments are never deleted, by either direction.
    expect(await EventStaff.countDocuments()).toBe(2);
  });

  it("apply after a rollback migrates the restored accounts again", async () => {
    await legacyDatabase();
    await applyRoleMigration();
    await rollbackRoleMigration();
    expect(await legacyRoleCount()).toBe(4);
    expect((await applyRoleMigration()).migrated).toBe(4);
    expect(await legacyRoleCount()).toBe(0);
  });
});
