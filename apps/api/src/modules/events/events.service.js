import mongoose from "mongoose";
import { SEAT_LIMITS } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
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
    if (event.status !== "draft") {
      throw new AppError(409, "EVENT_NOT_DRAFT", "Sections can only be added to a draft event");
    }
    return Section.create({ ...data, eventId: event._id });
  },

  async getSections(eventId) {
    return Section.find({ eventId }).sort({ createdAt: 1 }).lean();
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
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await Seat.deleteMany({ eventId: event._id }, { session });
        for (let i = 0; i < seats.length; i += 1000) {
          await Seat.insertMany(seats.slice(i, i + 1000), { session });
        }
      });
    } finally {
      await session.endSession();
    }
    return { seatCount: seats.length };
  },

  async publish(event) {
    if (event.status !== "draft") {
      throw new AppError(409, "EVENT_NOT_DRAFT", `Event is already ${event.status}`);
    }
    assertDateOrder(event);
    const [sections, seats] = await Promise.all([
      Section.countDocuments({ eventId: event._id }),
      Seat.countDocuments({ eventId: event._id }),
    ]);
    if (sections === 0)
      throw new AppError(409, "NOT_PUBLISHABLE", "Add at least one section first");
    if (seats === 0) throw new AppError(409, "NOT_PUBLISHABLE", "Generate the seat map first");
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
