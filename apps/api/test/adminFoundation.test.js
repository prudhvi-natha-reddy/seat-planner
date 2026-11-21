import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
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
import { authenticate } from "../src/middleware/auth.js";
import { requireAdmin } from "../src/middleware/requireAdmin.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { withTransaction } from "../src/lib/db.js";
import { User } from "../src/modules/auth/user.model.js";
import { AuditLog, AuditLogIsAppendOnly } from "../src/modules/admin/auditLog.model.js";
import { recordAudit } from "../src/modules/admin/audit.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

const api = (method, path, headers) => request(app)[method](`/api/v1${path}`).set(headers);

describe("requireAdmin re-checks the account on every request", () => {
  const mini = express();
  mini.get("/admin-only", authenticate(env.JWT_ACCESS_SECRET), requireAdmin, (req, res) =>
    res.json({ admin: req.admin }),
  );
  mini.use(errorHandler);
  const get = (headers) =>
    request(mini)
      .get("/admin-only")
      .set(headers ?? {});

  it("lets a current admin in", async () => {
    const admin = await userWithAuth("admin");
    const res = await get(admin.headers);
    expect(res.status).toBe(200);
    expect(res.body.admin.id).toBe(String(admin.user._id));
  });

  it("a demoted admin is refused at once, although their token still says admin", async () => {
    const admin = await userWithAuth("admin");
    await User.updateOne({ _id: admin.user._id }, { role: "buyer" });
    expect((await get(admin.headers)).status).toBe(403);
  });

  it("a deleted account is 401; other roles 403; no token 401", async () => {
    const gone = await userWithAuth("admin");
    await User.deleteOne({ _id: gone.user._id });
    expect((await get(gone.headers)).status).toBe(401);
    for (const role of ["buyer", "organizer", "staff"]) {
      expect((await get((await userWithAuth(role)).headers)).status).toBe(403);
    }
    expect((await get()).status).toBe(401);
  });
});

describe("no admin bypass on buyer and organizer routes", () => {
  it("an admin cannot hold seats (so cannot buy tickets)", async () => {
    const ev = await createPublishedEvent(app);
    const admin = await userWithAuth("admin");
    const res = await api("post", `/events/${ev.eventId}/holds`, admin.headers).send({
      seatIds: [ev.seatIds[0]],
    });
    expect(res.status).toBe(403);
  });

  it("an admin cannot read, release or pay a buyer's order through buyer routes", async () => {
    const ev = await createPublishedEvent(app);
    const buyer = await userWithAuth("buyer");
    const order = (
      await api("post", `/events/${ev.eventId}/holds`, buyer.headers).send({
        seatIds: [ev.seatIds[0]],
      })
    ).body.order;
    const admin = await userWithAuth("admin");
    expect((await api("get", `/orders/${order._id}`, admin.headers)).status).toBe(404);
    expect((await api("delete", `/orders/${order._id}/hold`, admin.headers)).status).toBe(403);
    expect((await api("post", `/orders/${order._id}/checkout`, admin.headers)).status).toBe(403);
    // The hold is untouched.
    expect((await api("get", `/orders/${order._id}`, buyer.headers)).body.order.status).toBe(
      "PENDING",
    );
  });

  it("an admin cannot edit, publish or staff another organizer's event, or see its draft", async () => {
    const org = await userWithAuth("organizer");
    const draft = (
      await api("post", "/events", org.headers).send({
        title: "Draft",
        venue: "Hall",
        startsAt: new Date(Date.now() + 30 * 86_400_000),
        salesOpenAt: new Date(Date.now() + 86_400_000),
        salesCloseAt: new Date(Date.now() + 29 * 86_400_000),
      })
    ).body.event;
    const admin = await userWithAuth("admin");
    expect(
      (await api("patch", `/events/${draft._id}`, admin.headers).send({ title: "X" })).status,
    ).toBe(403);
    expect((await api("post", `/events/${draft._id}/publish`, admin.headers)).status).toBe(403);
    expect((await api("get", `/events/${draft._id}/staff`, admin.headers)).status).toBe(403);
    expect((await api("get", `/events/${draft._id}`, admin.headers)).status).toBe(404);
  });
});

describe("audit log", () => {
  const entry = async () => ({
    actorId: (await userWithAuth("admin")).user._id,
    action: "ROLE_CHANGED",
    targetType: "user",
    targetId: new mongoose.Types.ObjectId(),
    reason: "Promoted to staff for the Friday show",
    details: { from: "buyer", to: "staff" },
  });

  it("records actor, action, target, reason and time inside the action's transaction", async () => {
    const e = await entry();
    await withTransaction((session) => recordAudit(session, e));
    const rows = await AuditLog.find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: e.actorId,
      action: "ROLE_CHANGED",
      targetType: "user",
      targetId: e.targetId,
      reason: e.reason,
      details: { from: "buyer", to: "staff" },
    });
    expect(rows[0].at).toBeInstanceOf(Date);
  });

  it("an action that aborts leaves no audit record", async () => {
    const e = await entry();
    await expect(
      withTransaction(async (session) => {
        await recordAudit(session, e);
        throw new Error("the action failed after logging");
      }),
    ).rejects.toThrow("the action failed");
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it("refuses to write outside a transaction", async () => {
    await expect(recordAudit(undefined, await entry())).rejects.toThrow(
      /inside the action's transaction/,
    );
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it("requires a reason", async () => {
    const e = await entry();
    await expect(
      withTransaction((session) => recordAudit(session, { ...e, reason: "" })),
    ).rejects.toThrow(/reason/);
  });

  it("is append-only: every update, replace and delete through the model throws", async () => {
    const e = await entry();
    await withTransaction((session) => recordAudit(session, e));
    const row = await AuditLog.findOne();
    const attempts = [
      () => AuditLog.updateOne({}, { reason: "rewritten" }),
      () => AuditLog.updateMany({}, { reason: "rewritten" }),
      () => AuditLog.findOneAndUpdate({}, { reason: "rewritten" }),
      () => AuditLog.replaceOne({}, { ...e, reason: "rewritten", at: new Date() }),
      () => AuditLog.findOneAndReplace({}, { ...e, reason: "rewritten", at: new Date() }),
      () => AuditLog.deleteOne({}),
      () => AuditLog.deleteMany({}),
      () => AuditLog.findOneAndDelete({}),
      () => row.deleteOne(),
      () => row.updateOne({ reason: "rewritten" }),
      () => {
        row.reason = "rewritten";
        return row.save();
      },
      () => AuditLog.insertMany([{ ...e, at: new Date() }]),
      () => AuditLog.bulkWrite([{ deleteOne: { filter: {} } }]),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toBeInstanceOf(AuditLogIsAppendOnly);
    }
    const rows = await AuditLog.find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe(e.reason);
  });
});
