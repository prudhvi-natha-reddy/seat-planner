import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { startDb, stopDb, clearDb } from "./helpers.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const id = () => new mongoose.Types.ObjectId();
const ticketFor = (eventId, seatId) => ({ orderId: id(), eventId, seatId, userId: id() });

describe("unique partial index on live tickets (the final guard)", () => {
  it("rejects a second live ticket for the same seat", async () => {
    const [eventId, seatId] = [id(), id()];
    await Ticket.create(ticketFor(eventId, seatId));
    await expect(Ticket.create(ticketFor(eventId, seatId))).rejects.toMatchObject({ code: 11000 });
  });

  it("when two sales race for one seat, exactly one ticket is written", async () => {
    const [eventId, seatId] = [id(), id()];
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => Ticket.create(ticketFor(eventId, seatId))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await Ticket.countDocuments({ eventId, seatId, isLive: true })).toBe(1);
  });

  it("a cancelled ticket (isLive: false) frees the seat for a new live ticket", async () => {
    const [eventId, seatId] = [id(), id()];
    const first = await Ticket.create(ticketFor(eventId, seatId));
    await Ticket.updateOne({ _id: first._id }, { status: "CANCELLED", isLive: false });
    await expect(Ticket.create(ticketFor(eventId, seatId))).resolves.toBeTruthy();
  });

  it("the same seat id in a different event is independent", async () => {
    const seatId = id();
    await Ticket.create(ticketFor(id(), seatId));
    await expect(Ticket.create(ticketFor(id(), seatId))).resolves.toBeTruthy();
  });
});
