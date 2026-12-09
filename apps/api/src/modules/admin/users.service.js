import { AppError } from "../../lib/errors.js";
import { emitConnectionsRevoked } from "../../lib/seatEvents.js";
import { withTransaction } from "../../lib/db.js";
import { paginate, escapeRegex, objectIdOr404 } from "../../lib/paginate.js";
import { User } from "../auth/user.model.js";
import { EventStaff } from "../staff/eventStaff.model.js";
import { recordAudit } from "./audit.js";
import { RoleGuard, ADMIN_ROLE_GUARD } from "./roleGuard.model.js";

const view = (u) => ({
  _id: String(u._id),
  name: u.name,
  email: u.email,
  role: u.role,
  createdAt: u.createdAt,
});

/** Search by email or name (case-insensitive substring), filter by role, newest first. */
export async function listUsers({ q, role, page, limit }) {
  const filter = { ...(role ? { role } : {}) };
  if (q) {
    const re = new RegExp(escapeRegex(q), "i");
    filter.$or = [{ email: re }, { name: re }];
  }
  const result = await paginate(User, filter, {
    page,
    limit,
    sort: { createdAt: -1, _id: -1 },
    projection: { name: 1, email: 1, role: 1, createdAt: 1 },
  });
  return { ...result, items: result.items.map(view) };
}

/**
 * Changes one account's role. Rules, all checked inside one transaction with the audit record:
 *  - an admin cannot change their own role (no accidental self-lockout);
 *  - the platform is never left without an admin, even when two admins demote each other at the
 *    same moment (see roleGuard.model.js); the acting admin must also still BE an admin when the
 *    transaction runs, since they may have just been demoted themselves;
 *  - an account leaving the `user` role loses its gate assignments (D4, agreed 2026-12-09): only
 *    `user` accounts work the gate (D1).
 * Admins never create accounts or passwords.
 * The new role reaches the person's access token at its next refresh (requireAdmin re-checks admin
 * access on every request, so a removed admin loses access at once). Their live-update connections
 * are closed after the commit; they reconnect at once and the handshake reads the new role.
 */
export async function changeRole(admin, userId, { role, reason }) {
  objectIdOr404(userId, "User not found");
  if (userId === admin.id) {
    throw new AppError(409, "OWN_ROLE", "You cannot change your own role. Ask another admin.");
  }
  // Make sure the guard document exists, outside the transaction: two transactions both creating
  // it would collide on its _id. A plain upsert here is safe to repeat.
  await RoleGuard.updateOne(
    { _id: ADMIN_ROLE_GUARD },
    { $setOnInsert: { version: 0 } },
    { upsert: true },
  );

  const result = await withTransaction(async (session) => {
    const user = await User.findById(userId, { role: 1, name: 1, email: 1 }, { session }).lean();
    if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
    if (user.role === role) throw new AppError(409, "SAME_ROLE", `This account is already ${role}`);

    if (user.role === "admin" || role === "admin") {
      await RoleGuard.updateOne({ _id: ADMIN_ROLE_GUARD }, { $inc: { version: 1 } }, { session });
      const actor = await User.findById(admin.id, { role: 1 }, { session }).lean();
      if (actor?.role !== "admin") {
        throw new AppError(403, "FORBIDDEN", "You are no longer an admin");
      }
    }

    await User.updateOne({ _id: userId }, { $set: { role } }, { session });

    if (user.role === "admin") {
      const admins = await User.countDocuments({ role: "admin" }).session(session);
      if (admins < 1) {
        throw new AppError(409, "LAST_ADMIN", "The platform must keep at least one admin");
      }
    }
    let removedAssignments = 0;
    if (user.role === "user") {
      removedAssignments = (await EventStaff.deleteMany({ staffId: userId }, { session }))
        .deletedCount;
    }
    await recordAudit(session, {
      actorId: admin.id,
      action: "ROLE_CHANGED",
      targetType: "user",
      targetId: userId,
      reason,
      details: { from: user.role, to: role, email: user.email, removedAssignments },
    });
    return { user: view({ ...user, role }), removedAssignments };
  });
  emitConnectionsRevoked(userId, "role-changed");
  return result;
}
