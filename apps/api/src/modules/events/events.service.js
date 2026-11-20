import mongoose from "mongoose";
import { SEAT_LIMITS } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { withTransaction } from "../../lib/db.js";
import { Event } from "./event.model.js";
import { Section } from "./section.model.js";
import { Seat } from "../seats/seat.model.js";
import { generateSeats } from "../seats/seatMap.js";

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isAdmin = (user) => user?.role === "admin";
const owns = (event, user) => !!user && (isAdmin(user) || String(event.organizerId) === user.id);

/** sales open < sales close <= event start. Checked on the merged values so PATCH cannot break it. */
function assertDateOrder({ startsAt, salesOpenAt, salesCloseAt }) {
  if (!(salesOpenAt < salesCloseAt)) {
    throw new AppError(400, "INVALID_DATES", "salesOpenAt must be before salesCloseAt");
  }
  if (!(salesCloseAt <= startsAt)) {
    throw new AppError(400, "INVALID_DATES", "salesCloseAt must not be after startsAt");
  }
}

/** Tiers and the seat map are locked once an event is on sale (orders reference them). */
function assertDraft(event, message) {
  if (event.status !== "draft") throw new AppError(409, "EVENT_NOT_DRAFT", message);
}

export const eventsService = {
  async createEvent(organizerId, data) {
    assertDateOrder(data);
    return Event.create({ ...data, organizerId, status: "draft" });
  },

  async updateEvent(event, patch) {
    if (event.status === "cancelled") {
      throw new AppError(409, "EVENT_CANCELLED", "Cancelled events cannot be edited");
    }
    const merged = {
      startsAt: patch.startsAt ?? event.startsAt,
      salesOpenAt: patch.salesOpenAt ?? event.salesOpenAt,
      salesCloseAt: patch.salesCloseAt ?? event.salesCloseAt,
    };
    assertDateOrder(merged);
    event.set(patch);
    return event.save();
  },

  /**
   * Ownership check shared by every owner-only route. Non-owners get 404, not 403, so event ids
   * cannot be probed to learn which ones exist (IDOR protection). Admin bypasses.
   */
  async getOwnedEvent(id, user) {
    const event = mongoose.isValidObjectId(id) ? await Event.findById(id) : null;
    if (!event || !owns(event, user)) throw new AppError(404, "NOT_FOUND", "Event not found");
    return event;
  },

  /** Public can see published events only; drafts are visible to their owner. */
  async getVisibleEvent(id, user) {
    const event = mongoose.isValidObjectId(id) ? await Event.findById(id) : null;
    if (!event || (event.status !== "published" && !owns(event, user))) {
      throw new AppError(404, "NOT_FOUND", "Event not found");
    }
    return event;
  },

  async addSection(event, data) {
    assertDraft(event, "Sections can only be added to a draft event");
    return Section.create({ ...data, eventId: event._id });
  },

  async getSections(eventId) {
    return Section.find({ eventId }).sort({ createdAt: 1 }).lean();
  },

  /** Edit a tier's name, price or colour while the event is a draft. */
  async updateSection(event, sectionId, patch) {
    assertDraft(event, "Price tiers can only be edited on a draft event");
    const section = mongoose.isValidObjectId(sectionId)
      ? await Section.findOneAndUpdate(
          { _id: sectionId, eventId: event._id },
          { $set: patch },
          { new: true, runValidators: true },
        ).lean()
      : null;
    if (!section) throw new AppError(404, "SECTION_NOT_FOUND", "Price tier not found");
    return section;
  },

  /**
   * Remove a tier and its seats in one transaction: a seat whose tier no longer exists would have no
   * price. The rest of the map is kept; the organizer regenerates it before publishing.
   */
  async deleteSection(event, sectionId) {
    assertDraft(event, "Price tiers can only be removed from a draft event");
    if (!mongoose.isValidObjectId(sectionId)) {
      throw new AppError(404, "SECTION_NOT_FOUND", "Price tier not found");
    }
    const deleted = await withTransaction(async (session) => {
      const r = await Section.deleteOne({ _id: sectionId, eventId: event._id }, { session });
      if (!r.deletedCount) return false;
      await Seat.deleteMany({ eventId: event._id, sectionId }, { session });
      return true;
    });
    if (!deleted) throw new AppError(404, "SECTION_NOT_FOUND", "Price tier not found");
  },

  /** The organizer's own events (drafts included), newest first, with seat and tier counts. */
  async listOwn(user, { page, limit }) {
    const filter = { organizerId: user.id };
    const [events, total] = await Promise.all([
      Event.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Event.countDocuments(filter),
    ]);
    const ids = events.map((e) => e._id);
    // Two grouped counts for the whole page instead of two queries per event (no N+1).
    const countBy = async (Model) => {
      const rows = await Model.aggregate([
        { $match: { eventId: { $in: ids } } },
        { $group: { _id: "$eventId", n: { $sum: 1 } } },
      ]);
      return new Map(rows.map((r) => [String(r._id), r.n]));
    };
    const [seatCounts, tierCounts] = await Promise.all([countBy(Seat), countBy(Section)]);
    const items = events.map((e) => ({
      ...e,
      seatCount: seatCounts.get(String(e._id)) ?? 0,
      tierCount: tierCounts.get(String(e._id)) ?? 0,
    }));
    return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
  },

  async listPublished({ q, page, limit }) {
    const filter = { status: "published" };
    if (q) {
      // Escaped: user input must never become a regex pattern (ReDoS / unintended matching).
      const rx = new RegExp(escapeRegex(q), "i");
      filter.$or = [{ title: rx }, { venue: rx }];
    }
    const [items, total] = await Promise.all([
      Event.find(filter)
        .sort({ startsAt: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Event.countDocuments(filter),
    ]);
    return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
  },

  /**
   * Replaces ALL seats of a draft event. Delete + insert run in one transaction so a failure halfway
   * never leaves the event with half a seat map. Published events are refused: seats may already be
   * referenced by orders/tickets.
   */
  async generateSeatMap(event, { sections }) {
    if (event.status !== "draft") {
      throw new AppError(
        409,
        "EVENT_NOT_DRAFT",
        "Seat map can only be generated for a draft event",
      );
    }
    const ids = sections.map((s) => s.sectionId);
    const owned = await Section.countDocuments({ _id: { $in: ids }, eventId: event._id });
    if (owned !== ids.length) {
      throw new AppError(400, "INVALID_SECTION", "Every sectionId must belong to this event");
    }
    const total = sections.reduce((n, s) => n + s.rows * s.seatsPerRow, 0);
    if (total > SEAT_LIMITS.MAX_SEATS_PER_EVENT) {
      throw new AppError(
        400,
        "TOO_MANY_SEATS",
        `An event can have at most ${SEAT_LIMITS.MAX_SEATS_PER_EVENT} seats (requested ${total})`,
      );
    }

    const seats = generateSeats({ eventId: event._id, sections });
    await withTransaction(async (session) => {
      await Seat.deleteMany({ eventId: event._id }, { session });
      for (let i = 0; i < seats.length; i += 1000) {
        await Seat.insertMany(seats.slice(i, i + 1000), { session });
      }
    });
    return { seatCount: seats.length };
  },

  async publish(event) {
    if (event.status !== "draft") {
      throw new AppError(409, "EVENT_NOT_DRAFT", `Event is already ${event.status}`);
    }
    assertDateOrder(event);
    const [sections, seatedSectionIds] = await Promise.all([
      Section.find({ eventId: event._id }, { name: 1 }).lean(),
      Seat.distinct("sectionId", { eventId: event._id }),
    ]);
    if (sections.length === 0) {
      throw new AppError(409, "NOT_PUBLISHABLE", "Add at least one section first");
    }
    if (seatedSectionIds.length === 0) {
      throw new AppError(409, "NOT_PUBLISHABLE", "Generate the seat map first");
    }
    // A tier with no seats would show up on sale with "0 left" forever.
    const seated = new Set(seatedSectionIds.map(String));
    const empty = sections.filter((s) => !seated.has(String(s._id)));
    if (empty.length) {
      throw new AppError(
        409,
        "NOT_PUBLISHABLE",
        `Tier "${empty[0].name}" has no seats. Generate the seat map again with every tier.`,
      );
    }
    // Conditional update: if two publish calls race, only one flips draft -> published.
    const updated = await Event.findOneAndUpdate(
      { _id: event._id, status: "draft" },
      { $set: { status: "published" } },
      { new: true },
    );
    if (!updated) throw new AppError(409, "EVENT_NOT_DRAFT", "Event is no longer a draft");
    return updated;
  },
};
