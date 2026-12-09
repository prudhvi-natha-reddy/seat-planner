import mongoose from "mongoose";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { ACTIVE_HOLD_STATUSES } from "@ticketing/shared";
import { startDb, stopDb, clearDb, env } from "./helpers.js";
import { signTicketPayload, verifyTicketPayload } from "../src/lib/hmac.js";
import { qrPayloadFor } from "../src/modules/tickets/tickets.service.js";
import { AuditLog, AuditLogIsAppendOnly } from "../src/modules/admin/auditLog.model.js";

/**
 * Upgrade U0 (2026-12-09): the guarantees the upgrade must not weaken, pinned in one place.
 *
 * Each index is read back from MongoDB after the startup index sync (`ensureIndexes`), not from the
 * Mongoose schema, so this checks what the database actually enforces. A change to any key, option
 * or partial filter below fails here and needs an explicit, approved decision. Behaviour under load
 * is tested elsewhere (holds, payments, extraPayments, scan); this file only stops the definitions
 * and the QR format from drifting.
 */

const { ObjectId } = mongoose.Types;
const collection = (name) => mongoose.connection.db.collection(name);

/** The parts of an index definition that decide what it enforces. */
async function indexDefinition(coll, name) {
  const index = (await collection(coll).indexes()).find((i) => i.name === name);
  if (!index) return undefined;
  const pick = { key: index.key, unique: index.unique ?? false };
  if (index.partialFilterExpression) pick.partialFilterExpression = index.partialFilterExpression;
  if (index.expireAfterSeconds !== undefined) pick.expireAfterSeconds = index.expireAfterSeconds;
  return pick;
}

const PROTECTED_INDEXES = [
  {
    why: "one hold per seat: the arbiter for concurrent holds",
    coll: "seatholds",
    name: "uniq_hold_per_seat",
    def: { key: { eventId: 1, seatId: 1 }, unique: true },
  },
  {
    why: "one live ticket per seat: the final guard against double sale",
    coll: "tickets",
    name: "uniq_live_ticket_per_seat",
    def: {
      key: { eventId: 1, seatId: 1 },
      unique: true,
      partialFilterExpression: { isLive: true },
    },
  },
  {
    why: "booking idempotency: a retried hold request returns the original order",
    coll: "orders",
    name: "uniq_user_idempotency_key",
    def: {
      key: { userId: 1, idempotencyKey: 1 },
      unique: true,
      partialFilterExpression: { idempotencyKey: { $type: "string" } },
    },
  },
  {
    why: "one active hold per user per event",
    coll: "orders",
    name: "uniq_active_hold_per_user_event",
    def: {
      key: { userId: 1, eventId: 1 },
      unique: true,
      partialFilterExpression: { status: { $in: ["PENDING", "PAYMENT_IN_PROGRESS"] } },
    },
  },
  {
    why: "one order per Razorpay order id (webhooks and callbacks find the order by it)",
    coll: "orders",
    name: "uniq_provider_order",
    def: {
      key: { providerOrderId: 1 },
      unique: true,
      partialFilterExpression: { providerOrderId: { $type: "string" } },
    },
  },
  {
    why: "an extra (duplicate) payment is recorded on one order only (MS-7)",
    coll: "orders",
    name: "uniq_extra_payment",
    def: {
      key: { "extraPayments.providerPaymentId": 1 },
      unique: true,
      partialFilterExpression: { "extraPayments.providerPaymentId": { $exists: true } },
    },
  },
  {
    why: "a webhook summary per Razorpay event id",
    coll: "webhookevents",
    name: "uniq_provider_event",
    def: { key: { providerEventId: 1 }, unique: true },
  },
  {
    why: "one outbox job per dedupe key (a refund is never queued twice)",
    coll: "outboxjobs",
    name: "uniq_outbox_dedupe",
    def: {
      key: { dedupeKey: 1 },
      unique: true,
      partialFilterExpression: { dedupeKey: { $type: "string" } },
    },
  },
  {
    why: "the purchase-limit ledger: one counter per buyer per event (write-skew guard)",
    coll: "purchasecounts",
    name: "uniq_purchase_count",
    def: { key: { eventId: 1, userId: 1 }, unique: true },
  },
  {
    why: "a seat's row and number are unique within its event",
    coll: "seats",
    name: "eventId_1_rowLabel_1_seatNumber_1",
    def: { key: { eventId: 1, rowLabel: 1, seatNumber: 1 }, unique: true },
  },
  {
    why: "a person is on an event's gate staff list at most once",
    coll: "eventstaffs",
    name: "uniq_staff_per_event",
    def: { key: { eventId: 1, staffId: 1 }, unique: true },
  },
];

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

describe("protected MongoDB indexes (definitions)", () => {
  for (const { coll, name, why, def } of PROTECTED_INDEXES) {
    it(`${coll}.${name}: ${why}`, async () => {
      expect(await indexDefinition(coll, name)).toEqual(def);
    });
  }

  it("the active-hold index covers exactly the shared ACTIVE_HOLD_STATUSES", () => {
    expect(ACTIVE_HOLD_STATUSES).toEqual(["PENDING", "PAYMENT_IN_PROGRESS"]);
  });

  it("processed webhook ids are unique by construction and kept forever (no TTL index)", async () => {
    const indexes = await collection("processedwebhooks").indexes();
    expect(indexes.map((i) => i.name)).toEqual(["_id_"]);
    expect(indexes.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);
  });
});

describe("protected MongoDB indexes (enforcement)", () => {
  const isDuplicateKey = (err) => err?.code === 11000;

  it("a second hold on the same seat is rejected by the database", async () => {
    const [eventId, seatId] = [new ObjectId(), new ObjectId()];
    const hold = () => ({
      eventId,
      seatId,
      orderId: new ObjectId(),
      userId: new ObjectId(),
      expiresAt: new Date(Date.now() + 300_000),
    });
    await collection("seatholds").insertOne(hold());
    const err = await collection("seatholds")
      .insertOne(hold())
      .catch((e) => e);
    expect(isDuplicateKey(err)).toBe(true);
  });

  it("a second live ticket for a seat is rejected; a cancelled one does not block resale", async () => {
    const [eventId, seatId] = [new ObjectId(), new ObjectId()];
    const ticket = (isLive) => ({
      eventId,
      seatId,
      orderId: new ObjectId(),
      userId: new ObjectId(),
      status: isLive ? "VALID" : "CANCELLED",
      isLive,
    });
    await collection("tickets").insertOne(ticket(false));
    await collection("tickets").insertOne(ticket(true));
    const err = await collection("tickets")
      .insertOne(ticket(true))
      .catch((e) => e);
    expect(isDuplicateKey(err)).toBe(true);
  });

  it("a second active order for the same user and event is rejected; finished ones are not", async () => {
    const [userId, eventId] = [new ObjectId(), new ObjectId()];
    const order = (status) => ({ userId, eventId, status, items: [], totalCents: 0 });
    await collection("orders").insertMany([order("EXPIRED"), order("PAID"), order("PENDING")]);
    const err = await collection("orders")
      .insertOne(order("PAYMENT_IN_PROGRESS"))
      .catch((e) => e);
    expect(isDuplicateKey(err)).toBe(true);
  });

  it("the same idempotency key from the same user is rejected", async () => {
    const userId = new ObjectId();
    const order = () => ({
      userId,
      eventId: new ObjectId(),
      status: "EXPIRED",
      idempotencyKey: "same-key-123",
    });
    await collection("orders").insertOne(order());
    const err = await collection("orders")
      .insertOne(order())
      .catch((e) => e);
    expect(isDuplicateKey(err)).toBe(true);
  });
});

describe("audit log stays append-only", () => {
  it("every update, replace and delete path through the model throws", async () => {
    const row = await AuditLog.create({
      actorId: new ObjectId(),
      action: "ROLE_CHANGED",
      targetType: "user",
      targetId: new ObjectId(),
      reason: "Invariant check",
      at: new Date(),
    });
    const filter = { _id: row._id };
    const attempts = {
      updateOne: () => AuditLog.updateOne(filter, { reason: "rewritten" }),
      updateMany: () => AuditLog.updateMany(filter, { reason: "rewritten" }),
      findOneAndUpdate: () => AuditLog.findOneAndUpdate(filter, { reason: "rewritten" }),
      replaceOne: () => AuditLog.replaceOne(filter, { reason: "rewritten" }),
      findOneAndReplace: () => AuditLog.findOneAndReplace(filter, { reason: "rewritten" }),
      deleteOne: () => AuditLog.deleteOne(filter),
      deleteMany: () => AuditLog.deleteMany(filter),
      findOneAndDelete: () => AuditLog.findOneAndDelete(filter),
      insertMany: () => AuditLog.insertMany([{ ...row.toObject(), _id: new ObjectId() }]),
      bulkWrite: () => AuditLog.bulkWrite([{ deleteOne: { filter } }]),
      "save of an existing row": () => {
        row.reason = "rewritten";
        return row.save();
      },
    };
    for (const [op, attempt] of Object.entries(attempts)) {
      await expect(attempt(), op).rejects.toBeInstanceOf(AuditLogIsAppendOnly);
    }
    const [stored] = await AuditLog.find().lean();
    expect(stored.reason).toBe("Invariant check");
    expect(await AuditLog.countDocuments()).toBe(1);
  });
});

describe("QR ticket payload format", () => {
  const TICKET_ID = "665f1c2e9b1e8a0012345678";
  /**
   * Known answer, computed independently of lib/hmac.js on 2026-12-09:
   *   printf 'ticket:<id>' | openssl dgst -sha256 -hmac <TICKET_QR_SECRET> -binary | base64url
   * Tickets already issued and emailed carry this exact format: any change to the message prefix,
   * the algorithm or the encoding would invalidate every one of them at the gate.
   */
  const KNOWN_PAYLOAD = `${TICKET_ID}.Q4CZeY5kTHhCeQDZC2-Awer4VRctmf6tx5UEUpbTm9Q`;

  it("is `<24-hex ticket id>.<43-char base64url HMAC-SHA256 of 'ticket:<id>'>`", () => {
    expect(env.TICKET_QR_SECRET).toBe("test-qr-secret-test-qr-secret-test-qr-secret");
    const payload = signTicketPayload(TICKET_ID, env.TICKET_QR_SECRET);
    expect(payload).toBe(KNOWN_PAYLOAD);
    expect(payload).toMatch(/^[a-f\d]{24}\.[A-Za-z0-9_-]{43}$/);
  });

  it("the QR endpoint and the ticket email sign with the same function and secret", () => {
    expect(qrPayloadFor(TICKET_ID, env)).toBe(KNOWN_PAYLOAD);
    expect(qrPayloadFor(new ObjectId(TICKET_ID), env)).toBe(KNOWN_PAYLOAD);
  });

  it("a previously issued payload still verifies, and only to its own ticket", () => {
    expect(verifyTicketPayload(KNOWN_PAYLOAD, env.TICKET_QR_SECRET)).toBe(TICKET_ID);
    expect(verifyTicketPayload(KNOWN_PAYLOAD, "another-secret-another-secret-123")).toBeNull();
    expect(verifyTicketPayload(KNOWN_PAYLOAD.toUpperCase(), env.TICKET_QR_SECRET)).toBeNull();
    expect(verifyTicketPayload(`${KNOWN_PAYLOAD}=`, env.TICKET_QR_SECRET)).toBeNull();
  });
});
