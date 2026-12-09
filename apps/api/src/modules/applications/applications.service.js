import { AppError } from "../../lib/errors.js";
import { emitConnectionsRevoked } from "../../lib/seatEvents.js";
import { withTransaction, isDuplicateKeyError } from "../../lib/db.js";
import { paginate, escapeRegex, objectIdOr404 } from "../../lib/paginate.js";
import { User } from "../auth/user.model.js";
import { EventStaff } from "../staff/eventStaff.model.js";
import { recordAudit } from "../admin/audit.js";
import { OrganizerApplication } from "./organizerApplication.model.js";

const view = (a, user) => ({
  _id: String(a._id),
  organization: a.organization,
  message: a.message,
  status: a.status,
  createdAt: a.createdAt,
  reviewedAt: a.reviewedAt,
  decisionReason: a.decisionReason,
  ...(user !== undefined
    ? {
        applicant: user
          ? { _id: String(user._id), name: user.name, email: user.email, role: user.role }
          : null,
      }
    : {}),
});

/** Buyer: ask to become an organizer. One pending application at a time. */
export async function apply(user, { organization, message }) {
  try {
    const app = await OrganizerApplication.create({ userId: user.id, organization, message });
    return view(app);
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(
        409,
        "APPLICATION_PENDING",
        "You already have an application waiting for review",
      );
    }
    throw err;
  }
}

/** Buyer: their latest application (or null). */
export async function myApplication(user) {
  const app = await OrganizerApplication.findOne({ userId: user.id })
    .sort({ createdAt: -1 })
    .lean();
  return app ? view(app) : null;
}

/** Admin: search by organization or applicant email/name; filter by status; newest first. */
export async function listApplications({ q, status, page, limit }) {
  const filter = { ...(status ? { status } : {}) };
  if (q) {
    const re = new RegExp(escapeRegex(q), "i");
    const users = await User.find({ $or: [{ email: re }, { name: re }] }, { _id: 1 })
      .limit(200)
      .lean();
    filter.$or = [{ organization: re }, { userId: { $in: users.map((u) => u._id) } }];
  }
  const result = await paginate(OrganizerApplication, filter, {
    page,
    limit,
    sort: { createdAt: -1, _id: -1 },
  });
  const users = await User.find(
    { _id: { $in: result.items.map((a) => a.userId) } },
    { name: 1, email: 1, role: 1 },
  ).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return { ...result, items: result.items.map((a) => view(a, byId.get(String(a.userId)) ?? null)) };
}

/**
 * Admin: approve or reject. One transaction holds the decision, the role change (approval) and the
 * audit record. Approval needs the applicant to still be a `user`: if an admin changed their role
 * in the meantime, approving would silently overwrite that, so it is refused instead (NOT_A_USER,
 * D12). Approval also removes the applicant's gate assignments, in the same transaction (D4):
 * only `user` accounts work the gate (D1).
 */
export async function decideApplication(admin, id, { approve, reason }) {
  objectIdOr404(id, "Application not found");
  const decided = await withTransaction(async (session) => {
    const now = new Date();
    const existing = await OrganizerApplication.findById(id, null, { session }).lean();
    if (!existing) throw new AppError(404, "NOT_FOUND", "Application not found");
    const app = await OrganizerApplication.findOneAndUpdate(
      { _id: id, status: "PENDING" },
      {
        $set: {
          status: approve ? "APPROVED" : "REJECTED",
          reviewedBy: admin.id,
          reviewedAt: now,
          decisionReason: reason,
        },
      },
      { session, new: true },
    ).lean();
    if (!app)
      throw new AppError(409, "APPLICATION_NOT_PENDING", "This application was already decided");

    let removedAssignments = 0;
    if (approve) {
      const r = await User.updateOne(
        { _id: app.userId, role: "user" },
        { $set: { role: "organizer" } },
        { session },
      );
      if (!r.modifiedCount) {
        throw new AppError(
          409,
          "NOT_A_USER",
          "The applicant's account is no longer a user account",
        );
      }
      removedAssignments = (await EventStaff.deleteMany({ staffId: app.userId }, { session }))
        .deletedCount;
    }
    await recordAudit(session, {
      actorId: admin.id,
      action: approve ? "APPLICATION_APPROVED" : "APPLICATION_REJECTED",
      targetType: "application",
      targetId: app._id,
      reason,
      details: {
        userId: String(app.userId),
        organization: app.organization,
        ...(approve ? { from: "user", to: "organizer", removedAssignments } : {}),
      },
      at: now,
    });
    return { application: view(app), userId: app.userId };
  });
  // Approval made them an organizer: their live-update connections reconnect with the new role.
  if (approve) emitConnectionsRevoked(decided.userId, "role-changed");
  return decided.application;
}
