import { describe, it, expect } from "vitest";
import {
  toLocalInput,
  fromLocalInput,
  rupeesToPaise,
  paiseToRupees,
  validateDetails,
  deriveMapConfig,
  previewSeats,
  sameConfig,
  totalSeats,
  EMPTY_DETAILS,
} from "../src/lib/forms.js";

describe("datetime-local conversion", () => {
  it("round-trips a local time through UTC", () => {
    const local = "2026-12-20T19:30";
    expect(toLocalInput(fromLocalInput(local))).toBe(local);
  });
  it("rejects empty and invalid input", () => {
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("not a date")).toBeNull();
    expect(toLocalInput(null)).toBe("");
  });
});

describe("money input", () => {
  it("converts rupees to integer paise without float errors", () => {
    expect(rupeesToPaise("2500")).toBe(250000);
    expect(rupeesToPaise("2499.5")).toBe(249950);
    expect(rupeesToPaise("0.1")).toBe(10);
    expect(rupeesToPaise("19.99")).toBe(1999); // 19.99 * 100 in floating point is 1998.9999…
    expect(rupeesToPaise(" 15 ")).toBe(1500);
  });
  it("rejects bad prices", () => {
    for (const bad of ["", "abc", "-5", "1.234", "1,000", "1e3", "10000001"]) {
      expect(rupeesToPaise(bad)).toBeNull();
    }
  });
  it("formats paise back for editing", () => {
    expect(paiseToRupees(250000)).toBe("2500");
    expect(paiseToRupees(249950)).toBe("2499.50");
    expect(paiseToRupees(1999)).toBe("19.99");
    expect(paiseToRupees(5)).toBe("0.05");
  });
});

describe("event details validation", () => {
  const valid = {
    ...EMPTY_DETAILS,
    title: "Show",
    venue: "Hall",
    salesOpenAt: "2026-12-01T10:00",
    salesCloseAt: "2026-12-20T18:00",
    startsAt: "2026-12-20T19:30",
  };
  it("accepts a valid event", () => {
    expect(validateDetails(valid)).toEqual({});
  });
  it("flags missing fields", () => {
    expect(Object.keys(validateDetails(EMPTY_DETAILS)).sort()).toEqual(
      ["salesCloseAt", "salesOpenAt", "startsAt", "title", "venue"].sort(),
    );
  });
  it("enforces the same date order as the API", () => {
    expect(validateDetails({ ...valid, salesCloseAt: "2026-11-30T10:00" }).salesCloseAt).toMatch(
      /after they open/,
    );
    expect(validateDetails({ ...valid, salesCloseAt: "2026-12-21T10:00" }).salesCloseAt).toMatch(
      /before the show/,
    );
  });
});

describe("seat map editor", () => {
  const sections = [{ _id: "s1" }, { _id: "s2" }, { _id: "s3" }];
  const config = [
    { sectionId: "s1", rows: 2, seatsPerRow: 3 },
    { sectionId: "s2", rows: 1, seatsPerRow: 4 },
  ];

  it("the preview has exactly rows x seats per tier", () => {
    const seats = previewSeats(config);
    expect(seats).toHaveLength(10);
    expect(totalSeats(config)).toBe(10);
    expect(new Set(seats.map((s) => s.seatId)).size).toBe(10);
  });

  it("reads rows x seats back from saved seats; tiers without seats come back empty", () => {
    const saved = deriveMapConfig(sections, previewSeats(config));
    expect(saved).toEqual([
      { sectionId: "s1", rows: 2, seatsPerRow: 3 },
      { sectionId: "s2", rows: 1, seatsPerRow: 4 },
      { sectionId: "s3", rows: 0, seatsPerRow: 0 },
    ]);
  });

  it("detects unsaved changes", () => {
    expect(
      sameConfig(
        config,
        config.map((c) => ({ ...c })),
      ),
    ).toBe(true);
    expect(sameConfig(config, [{ ...config[0], rows: 9 }, config[1]])).toBe(false);
  });
});
