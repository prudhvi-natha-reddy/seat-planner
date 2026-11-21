import { describe, it, expect } from "vitest";
import { fillDays, niceScale, percent, percentLabel, dayLabel } from "../src/lib/analytics.js";
import { validateDetails, eventToForm } from "../src/lib/forms.js";

describe("analytics helpers", () => {
  it("fills quiet days with zeros between the first and last sale (across a month end)", () => {
    const days = fillDays([
      { date: "2026-11-29", orders: 1, tickets: 2, revenueCents: 300000 },
      { date: "2026-12-02", orders: 2, tickets: 3, revenueCents: 320000 },
    ]);
    expect(days.map((d) => d.date)).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(days.map((d) => d.revenueCents)).toEqual([300000, 0, 0, 320000]);
    expect(fillDays([])).toEqual([]);
  });

  it("picks a round axis maximum at or above the data, with evenly spaced ticks from zero", () => {
    expect(niceScale(620000)).toEqual({ max: 800000, ticks: [0, 200000, 400000, 600000, 800000] });
    expect(niceScale(37).max).toBe(40);
    expect(niceScale(0)).toEqual({ max: 1, ticks: [0, 1] });
    const { max, ticks } = niceScale(1234567);
    expect(max).toBeGreaterThanOrEqual(1234567);
    expect(ticks[0]).toBe(0);
    expect(ticks.at(-1)).toBe(max);
  });

  it("percent and day labels", () => {
    expect(percent(5, 20)).toBe(25);
    expect(percent(1, 3)).toBe(33);
    expect(percent(3, 0)).toBe(0);
    expect(dayLabel("2026-11-21")).toBe("21 Nov");
    expect(percentLabel(2, 2000)).toBe("<1%"); // not "0%": something was sold
    expect(percentLabel(0, 2000)).toBe("0%");
    expect(percentLabel(1999, 2000)).toBe(">99%"); // not "100%": one seat is left
    expect(percentLabel(2000, 2000)).toBe("100%");
    expect(percentLabel(5, 20)).toBe("25%");
    expect(percentLabel(1, 0)).toBe("0%");
  });
});

describe("tickets per buyer in the event form", () => {
  const valid = {
    ...eventToForm(null),
    title: "Show",
    venue: "Hall",
    startsAt: "2026-12-20T19:30",
    salesOpenAt: "2026-12-01T10:00",
    salesCloseAt: "2026-12-20T18:00",
  };
  it("defaults to 6 and accepts 1-20", () => {
    expect(eventToForm(null).maxTicketsPerBuyer).toBe(6);
    expect(
      eventToForm({ ...valid, startsAt: new Date(), maxTicketsPerBuyer: 2 }).maxTicketsPerBuyer,
    ).toBe(2);
    for (const n of [1, 6, 20])
      expect(validateDetails({ ...valid, maxTicketsPerBuyer: n })).toEqual({});
  });
  it("rejects anything else", () => {
    for (const n of [0, 21, 2.5, NaN]) {
      expect(validateDetails({ ...valid, maxTicketsPerBuyer: n }).maxTicketsPerBuyer).toMatch(
        /Between 1 and 20/,
      );
    }
  });
});
