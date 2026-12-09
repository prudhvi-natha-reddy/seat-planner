import mongoose from "mongoose";
import { MAX_STAFF_PER_EVENT } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { isDuplicateKeyError } from "../../lib/db.js";
import { User } from "../auth/user.model.js";
import { Event } from "../events/event.model.js";
import { EventStaff } from "./eventStaff.model.js";

const toRow = (assignment, user) => ({
  staffId: String(assignment.staffId),
  name: user?.name ?? "Deleted account",
  email: user?.email ?? "",
  assignedAt: assignment.createdAt,
});

/**
 * The events a user can work the gate for right now (D2, agreed 2026-12-09): they are on the
 * event's staff list and the event is not cancelled. Two indexed reads
 * (`eventstaffs { staffId, createdAt }`, then events by `_id`).
 * @returns {Promise<import("mongoose").Types.ObjectId[]>}
 */
export async function activeGateEventIds(userId) {
  if (!mongoose.isValidObjectId(userId)) return [];
  const assignments = await EventStaff.find({ staffId: userId }, { eventId: 1, _id: 0 }).lean();
  if (!assignments.length) return [];
  const events = await Event.find(
    { _id: { $in: assignments.map((a) => a.eventId) }, status: { $ne: "cancelled" } },
    { _id: 1 },
  ).lean();
  return events.map((e) => e._id);
}

export const staffService = {
  /** Staff assigned to an event (caller has already checked the event is theirs). */
  async list(event) {
    const assignments = await EventStaff.find({ eventId: event._id }).sort({ createdAt: 1 }).lean();
    const users = await User.find(
      { _id: { $in: assignments.map((a) => a.staffId) } },
      { name: 1, email: 1 },
    ).lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    return assignments.map((a) => toRow(a, byId.get(String(a.staffId))));
  },

  /**
   * Gives a `user` account gate access to this event, by email (D1, D3, agreed 2026-12-09).
   * Organizer and admin accounts cannot be assigned. Unknown emails and organizer or admin
   * accounts get the SAME 404, so the form does not tell them apart. It does tell an organizer
   * that an email has a user account, as sign-up already does (SR-16; D3, accepted).
   */
  async assign(event, organizer, email) {
    if (event.status === "cancelled") {
      throw new AppError(409, "EVENT_CANCELLED", "Staff cannot be assigned to a cancelled event");
    }
    const user = await User.findOne({ email, role: "user" }, { name: 1, email: 1 }).lean();
    if (!user) {
      throw new AppError(
        404,
        "STAFF_NOT_FOUND",
        "No user account that can be gate staff uses that email",
      );
    }

    // Soft cap: two simultaneous adds at the limit could both pass; harmless for a staff list.
    if ((await EventStaff.countDocuments({ eventId: event._id })) >= MAX_STAFF_PER_EVENT) {
      throw new AppError(
        409,
        "TOO_MANY_STAFF",
        `An event can have at most ${MAX_STAFF_PER_EVENT} staff`,
      );
    }
    try {
      const assignment = await EventStaff.create({
        eventId: event._id,
        staffId: user._id,
        assignedBy: organizer.id,
      });
      return toRow(assignment, user);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(409, "ALREADY_ASSIGNED", "This person is already on the staff list");
      }
      throw err;
    }
  },

  async unassign(event, staffId) {
    const r = mongoose.isValidObjectId(staffId)
      ? await EventStaff.deleteOne({ eventId: event._id, staffId })
      : { deletedCount: 0 };
    if (!r.deletedCount)
      throw new AppError(404, "NOT_ASSIGNED", "That person is not on the staff list");
  },

  /** Events a user can work the gate for (active assignments, D2), soonest first. */
  async assignmentsFor(user) {
    const ids = await activeGateEventIds(user.id);
    if (!ids.length) return [];
    return Event.find({ _id: { $in: ids } }, { title: 1, venue: 1, startsAt: 1, status: 1 })
      .sort({ startsAt: 1 })
      .lean();
  },
};
