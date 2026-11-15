import { describe, it, expect } from "vitest";
import {
  generateSeats,
  rowLabel,
  SEAT_SPACING,
  SECTION_GAP,
} from "../src/modules/seats/seatMap.js";

describe("rowLabel", () => {
  it("runs A..Z then AA, AB", () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(rowLabel)).toEqual([
      "A",
      "B",
      "Z",
      "AA",
      "AB",
      "AZ",
      "BA",
      "ZZ",
      "AAA",
    ]);
  });
});

describe("generateSeats", () => {
  const input = {
    eventId: "e1",
    sections: [
      { sectionId: "s1", rows: 2, seatsPerRow: 3 },
      { sectionId: "s2", rows: 1, seatsPerRow: 2 },
    ],
  };
  const seats = generateSeats(input);

  it("creates rows x seatsPerRow seats per section", () => {
    expect(seats.filter((s) => s.sectionId === "s1")).toHaveLength(6);
    expect(seats.filter((s) => s.sectionId === "s2")).toHaveLength(2);
  });

  it("numbers seats from 1 and positions them on a grid", () => {
    expect(seats[0]).toMatchObject({ rowLabel: "A", seatNumber: 1, x: 0, y: 0 });
    expect(seats[2]).toMatchObject({ rowLabel: "A", seatNumber: 3, x: 2 * SEAT_SPACING, y: 0 });
    expect(seats[3]).toMatchObject({ rowLabel: "B", seatNumber: 1, x: 0, y: SEAT_SPACING });
  });

  it("stacks the next section below with a gap and continues row labels", () => {
    const first = seats.find((s) => s.sectionId === "s2");
    expect(first).toMatchObject({ rowLabel: "C", y: 2 * SEAT_SPACING + SECTION_GAP });
  });

  it("never repeats (rowLabel, seatNumber) within an event", () => {
    const keys = seats.map((s) => `${s.rowLabel}-${s.seatNumber}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
