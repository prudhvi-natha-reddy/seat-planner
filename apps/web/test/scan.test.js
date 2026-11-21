import { describe, it, expect } from "vitest";
import { scanView, createRepeatFilter } from "../src/lib/scan.js";

const ticket = {
  seat: { rowLabel: "B", seatNumber: 7 },
  section: { name: "Gold" },
  usedAt: "2026-11-21T14:05:00Z", // 7:35 pm IST
};

describe("what the gate shows", () => {
  it("VALID is green with the seat", () => {
    expect(scanView({ result: "VALID", ticket })).toEqual({
      tone: "go",
      headline: "Valid: let them in",
      detail: "Gold · Row B · Seat 7",
    });
  });
  it("ALREADY_USED says when, in IST", () => {
    const v = scanView({ result: "ALREADY_USED", ticket });
    expect(v.tone).toBe("stop");
    expect(v.detail).toBe("Scanned at 7:35 pm · Gold · Row B · Seat 7");
  });
  it("INVALID and WRONG_EVENT explain the reason and reveal nothing else", () => {
    expect(scanView({ result: "INVALID", reason: "CANCELLED", ticket: null })).toMatchObject({
      tone: "stop",
      detail: "This ticket was cancelled (the booking was refunded).",
    });
    expect(scanView({ result: "INVALID", reason: "BAD_CODE" }).detail).toMatch(/altered/);
    expect(scanView({ result: "WRONG_EVENT", reason: "OTHER_EVENT" })).toEqual({
      tone: "wrong",
      headline: "Wrong event",
      detail: "This ticket is for a different event.",
    });
    expect(scanView({ result: "WRONG_EVENT", reason: "NOT_ASSIGNED" }).detail).toMatch(
      /staff list/,
    );
  });
  it("anything unexpected is a neutral 'could not check', never a green light", () => {
    for (const odd of [undefined, {}, { result: "MAYBE" }]) {
      expect(scanView(odd).tone).toBe("wrong");
    }
  });
});

describe("repeat filter for camera reads", () => {
  it("lets a code through once, ignores the same code for the window, never blocks a new one", () => {
    let t = 0;
    const accept = createRepeatFilter({ windowMs: 3000, now: () => t });
    expect(accept("A")).toBe(true);
    t = 100;
    expect(accept("A")).toBe(false); // same code, next video frame
    expect(accept("B")).toBe(true); // the next person in the queue
    t = 200;
    expect(accept("A")).toBe(true); // a different code came in between
    t = 3300;
    expect(accept("A")).toBe(true); // window passed: scanning the same ticket again is allowed
  });
});
