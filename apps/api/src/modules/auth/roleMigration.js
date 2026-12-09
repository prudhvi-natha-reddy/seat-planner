import mongoose from "mongoose";
import { LEGACY_ROLE_MAP } from "@ticketing/shared";
import { withTransaction, isDuplicateKeyError } from "../../lib/db.js";
import { User } from "./user.model.js";
import { EventStaff } from "../staff/eventStaff.model.js";
import { OrganizerApplication } from "../applications/organizerApplication.model.js";

/**
 * Upgrade U1 role migration (D6, agreed 2026-12-09): `buyer` and `staff` become `user`.
 *
 * Each changed account gets one `rolemigrations` record (`_id` = the user's id, `from`, `to`, `at`),
 * written in the same transaction as the role change. It is what `--rollback` uses, and the only
 * record of the change: the audit log is for admin actions and is not written to.
 * Nothing else is touched: gate assignments (`eventstaffs`), orders, tickets, scan logs,
 * applications and audit rows stay exactly as they are, so assignments carry over unchanged.
 *
 * Run by hand only (scripts/migrate-roles.js), never by the app.
 */
const roleMigrationSchema = new mongoose.Schema(
  {
    _id: { type: mongoose.Schema.Types.ObjectId, required: true },
    from: { type: String, required: true },
    to: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { versionKey: false },
);
export const RoleMigration = mongoose.model("RoleMigration", roleMigrationSchema, "rolemigrations");

export const LEGACY_ROLES = Object.keys(LEGACY_ROLE_MAP);

/** Accounts that still have a pre-U1 role. Reads the `{ role, createdAt, _id }` index. */
export const legacyRoleCount = () => User.countDocuments({ role: { $in: LEGACY_ROLES } });

export class LegacyRolesInDatabase extends Error {}

/**
 * At every start (lifecycle.js): accounts with a pre-U1 role cannot use the user routes as
 * expected, so production refuses to start until the migration has run; development only warns.
 */
export async function checkRoleMigration({ production, logger }) {
  const n = await legacyRoleCount();
  if (!n) return;
  const message =
    `${n} account${n === 1 ? "" : "s"} still ha${n === 1 ? "s" : "ve"} a pre-U1 role (buyer or staff). ` +
    "Run `node src/scripts/migrate-roles.js --dry-run`, then `--apply` (see docs/migrations.md).";
  if (production) throw new LegacyRolesInDatabase(`Refusing to start: ${message}`);
  logger.warn(message);
}

/** What `--apply` would do. Reads only. */
export async function planRoleMigration() {
  const byRole = Object.fromEntries(
    (await User.aggregate([{ $group: { _id: "$role", n: { $sum: 1 } } }])).map((r) => [r._id, r.n]),
  );
  const staffIds = (await User.find({ role: "staff" }, { _id: 1 }).lean()).map((u) => u._id);
  const staffWithAssignments = (
    await EventStaff.distinct("staffId", { staffId: { $in: staffIds } })
  ).length;
  return {
    byRole,
    willChange: Object.fromEntries(LEGACY_ROLES.map((r) => [r, byRole[r] ?? 0])),
    staffWithAssignments,
    staffWithoutAssignments: staffIds.length - staffWithAssignments,
    assignments: await EventStaff.countDocuments({ staffId: { $in: staffIds } }),
    pendingApplications: await OrganizerApplication.countDocuments({ status: "PENDING" }),
    alreadyRecorded: await RoleMigration.estimatedDocumentCount(),
  };
}

/**
 * Changes one account, if it still has the legacy role `from`, and records the change, in one
 * transaction. Returns false when there was nothing to do (already changed, by this run, a
 * concurrent run, or an admin), so running twice, or two runs at once, changes each account once.
 */
export async function migrateAccount(userId, from, now = new Date()) {
  try {
    return await withTransaction(async (session) => {
      const to = LEGACY_ROLE_MAP[from];
      const r = await User.updateOne(
        { _id: userId, role: from },
        { $set: { role: to } },
        { session },
      );
      if (!r.modifiedCount) return false;
      await RoleMigration.create([{ _id: userId, from, to, at: now }], { session });
      return true;
    });
  } catch (err) {
    // Another run recorded it first (its transaction committed between our read and our insert).
    if (isDuplicateKeyError(err)) return false;
    throw err;
  }
}

/**
 * `--apply`. Batches of accounts with a legacy role, oldest id first, until none is left.
 * @returns {Promise<{ migrated: number, byFrom: Record<string, number> }>}
 */
export async function applyRoleMigration({ batchSize = 500, now = new Date() } = {}) {
  const byFrom = Object.fromEntries(LEGACY_ROLES.map((r) => [r, 0]));
  let lastId = null;
  for (;;) {
    const batch = await User.find(
      { role: { $in: LEGACY_ROLES }, ...(lastId ? { _id: { $gt: lastId } } : {}) },
      { role: 1 },
    )
      .sort({ _id: 1 })
      .limit(batchSize)
      .lean();
    if (!batch.length) break;
    for (const u of batch) {
      if (await migrateAccount(u._id, u.role, now)) byFrom[u.role] += 1;
    }
    lastId = batch.at(-1)._id;
  }
  return { migrated: Object.values(byFrom).reduce((a, b) => a + b, 0), byFrom };
}

/**
 * `--rollback`, after the pre-U1 code is deployed again:
 *  - every recorded account still at its new role gets its old role back, and its record goes;
 *  - accounts whose role changed since (for example promoted to organizer) are left as they are,
 *    with their record, and listed;
 *  - accounts created after the migration (role `user`, no record) become `buyer`;
 *  - gate assignments held by an account that is not `staff` afterwards are listed: the pre-U1
 *    code only lets `staff` accounts scan.
 */
export async function rollbackRoleMigration() {
  let restored = 0;
  const changedSince = [];
  for (const rec of await RoleMigration.find().sort({ _id: 1 }).lean()) {
    const done = await withTransaction(async (session) => {
      const r = await User.updateOne(
        { _id: rec._id, role: rec.to },
        { $set: { role: rec.from } },
        { session },
      );
      if (!r.modifiedCount) return false;
      await RoleMigration.deleteOne({ _id: rec._id }, { session });
      return true;
    });
    if (done) restored += 1;
    else changedSince.push(String(rec._id));
  }
  const newAccounts = (await User.updateMany({ role: "user" }, { $set: { role: "buyer" } }))
    .modifiedCount;
  const staffIds = (await User.find({ role: "staff" }, { _id: 1 }).lean()).map((u) => u._id);
  const orphaned = await EventStaff.find(
    { staffId: { $nin: staffIds } },
    { eventId: 1, staffId: 1, _id: 0 },
  ).lean();
  return {
    restored,
    newAccountsToBuyer: newAccounts,
    changedSince,
    assignmentsHeldByNonStaff: orphaned.map((a) => ({
      eventId: String(a.eventId),
      userId: String(a.staffId),
    })),
  };
}
