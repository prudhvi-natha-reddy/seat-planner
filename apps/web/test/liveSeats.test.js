import { describe, it, expect } from "vitest";
import { applyEntry, createSeatJournal, toSeatState } from "../src/lib/liveSeats.js";

const snapshot = (statuses) => ({
  eventId: "e1",
  seats: Object.entries(statuses).map(([seatId, status], i) => ({
    seatId,
    sectionId: "s1",
    rowLabel: "A",
    seatNumber: i + 1,
    x: i * 30,
    y: 0,
    status,
  })),
});

describe("toSeatState", () => {
  it("splits the snapshot into a status-free layout and a status map", () => {
    const state = toSeatState(snapshot({ a: "available", b: "held" }));
    expect(state.seats.every((s) => !("status" in s))).toBe(true);
    expect([...state.status]).toEqual([
      ["a", "available"],
      ["b", "held"],
    ]);
  });
});

describe("applyEntry", () => {
  const base = () => toSeatState(snapshot({ a: "available", b: "available", c: "sold" }));

  it("a live batch replaces the status map but keeps the layout array", () => {
    const state = base();
    const next = applyEntry(state, { changes: [{ seatId: "a", status: "held" }] });
    expect(next.status.get("a")).toBe("held");
    expect(next.seats).toBe(state.seats); // same array: the seat map's layout memos stay valid
    expect(state.status.get("a")).toBe("available"); // the old state is untouched
  });

  it("a batch that changes nothing returns the same state", () => {
    const state = base();
    expect(applyEntry(state, { changes: [{ seatId: "c", status: "sold" }] })).toBe(state);
  });

  it("a join reply is the whole picture: unlisted seats become available", () => {
    const state = applyEntry(base(), { changes: [{ seatId: "a", status: "held" }] });
    const next = applyEntry(state, { statuses: { b: "held" } });
    expect(Object.fromEntries(next.status)).toEqual({ a: "available", b: "held", c: "available" });
    expect(next.seats).toBe(state.seats);
  });
});

describe("createSeatJournal: the snapshot race", () => {
  it("replays live updates that arrived while the request was in flight", () => {
    const journal = createSeatJournal();
    journal.record("e1", { changes: [{ seatId: "a", status: "held" }] }); // before: not kept
    const mark = journal.begin("e1");
    journal.record("e1", { changes: [{ seatId: "b", status: "held" }] }); // during the request

    // The server read this snapshot BEFORE b was held, so on its own it would undo that update.
    const response = toSeatState(snapshot({ a: "held", b: "available" }));
    const result = journal.replay("e1", mark, response);
    journal.end("e1");

    expect(Object.fromEntries(result.status)).toEqual({ a: "held", b: "held" });
  });

  it("replays in arrival order, so the newest status wins", () => {
    const journal = createSeatJournal();
    const mark = journal.begin("e1");
    journal.record("e1", { changes: [{ seatId: "a", status: "held" }] });
    journal.record("e1", { changes: [{ seatId: "a", status: "available" }] });
    const result = journal.replay("e1", mark, toSeatState(snapshot({ a: "held" })));
    expect(result.status.get("a")).toBe("available");
  });

  it("a join reply during the request also wins over the response", () => {
    const journal = createSeatJournal();
    const mark = journal.begin("e1");
    journal.record("e1", { statuses: { a: "sold" } });
    const result = journal.replay("e1", mark, toSeatState(snapshot({ a: "available" })));
    expect(result.status.get("a")).toBe("sold");
  });

  it("overlapping requests each replay from their own start", () => {
    const journal = createSeatJournal();
    const first = journal.begin("e1");
    journal.record("e1", { changes: [{ seatId: "a", status: "held" }] });
    const second = journal.begin("e1");
    journal.record("e1", { changes: [{ seatId: "b", status: "held" }] });

    const fresh = () => toSeatState(snapshot({ a: "available", b: "available" }));
    expect(Object.fromEntries(journal.replay("e1", first, fresh()).status)).toEqual({
      a: "held",
      b: "held",
    });
    journal.end("e1");
    // The second request started after "a" was held, so only "b" is replayed for it (its real
    // response would already contain "a"; a blank one makes the difference visible here).
    expect(Object.fromEntries(journal.replay("e1", second, fresh()).status)).toEqual({
      a: "available",
      b: "held",
    });
    journal.end("e1");
  });

  it("keeps nothing once no request is in flight", () => {
    const journal = createSeatJournal();
    journal.begin("e1");
    journal.begin("e2");
    journal.record("e1", { changes: [] });
    journal.end("e1");
    journal.end("e2");
    expect(journal.size()).toBe(0);
    journal.record("e1", { changes: [{ seatId: "a", status: "held" }] }); // nobody listening
    expect(journal.size()).toBe(0);
  });
});
