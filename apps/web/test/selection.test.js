import { describe, it, expect, beforeEach } from "vitest";
import { useSelection } from "../src/store/selection.js";
import {
  buildStatusMap,
  applyChanges,
  displayStatus,
} from "../src/components/seatmap/seatStatus.js";

const store = () => useSelection.getState();
beforeEach(() => store().clear());

describe("selection store", () => {
  it("toggles seats on and off", () => {
    store().toggle("a");
    expect([...store().selected]).toEqual(["a"]);
    store().toggle("a");
    expect(store().selected.size).toBe(0);
  });

  it("caps the selection at 6", () => {
    for (const id of ["1", "2", "3", "4", "5", "6"]) expect(store().toggle(id)).toBe(true);
    expect(store().toggle("7")).toBe(false);
    expect(store().selected.size).toBe(6);
  });

  it("on 409 drops only the taken seats and remembers them", () => {
    ["a", "b", "c"].forEach((id) => store().toggle(id));
    store().rejectSeats(["b"]);
    expect([...store().selected]).toEqual(["a", "c"]);
    expect([...store().rejected]).toEqual(["b"]);
    store().toggle("d"); // any new interaction clears the highlight
    expect(store().rejected.size).toBe(0);
  });

  it("drops seats someone else took and flags them; unknown seats are left alone", () => {
    ["a", "b", "c"].forEach((id) => store().toggle(id));
    const status = { a: "held", b: "available" }; // c: unknown (e.g. seats not loaded yet)
    expect(store().pruneUnavailable((id) => status[id])).toEqual(["a"]);
    expect([...store().selected]).toEqual(["b", "c"]);
    expect([...store().rejected]).toEqual(["a"]); // drives the "Someone beat you to it" notice

    status.b = "sold"; // a second loss adds to the flag instead of replacing it
    expect(store().pruneUnavailable((id) => status[id])).toEqual(["b"]);
    expect([...store().rejected].sort()).toEqual(["a", "b"]);
  });

  it("un-flags a taken seat once it is back on sale, so it can be picked again", () => {
    store().toggle("a");
    store().pruneUnavailable(() => "held");
    expect([...store().rejected]).toEqual(["a"]);
    store().pruneUnavailable(() => "available"); // the other buyer released it
    expect(store().rejected.size).toBe(0);
    expect(store().selected.size).toBe(0); // not re-selected behind the user's back
  });

  it("pruning with nothing taken changes nothing", () => {
    store().toggle("a");
    const before = store();
    expect(store().pruneUnavailable(() => "available")).toEqual([]);
    expect(store()).toBe(before); // no state update, so no re-render
  });

  it("switching events clears the selection", () => {
    store().setEvent("e1");
    store().toggle("a");
    store().setEvent("e1");
    expect(store().selected.size).toBe(1);
    store().setEvent("e2");
    expect(store().selected.size).toBe(0);
  });
});

describe("seat status map", () => {
  it("builds a map and applies changes immutably", () => {
    const m = buildStatusMap([
      { seatId: "a", status: "available" },
      { seatId: "b", status: "sold" },
    ]);
    const next = applyChanges(m, [{ seatId: "a", status: "held" }]);
    expect(m.get("a")).toBe("available");
    expect(next.get("a")).toBe("held");
    expect(next.get("b")).toBe("sold");
  });

  it("returns the same map for a no-op update, and ignores seats it does not know", () => {
    const m = buildStatusMap([{ seatId: "a", status: "held" }]);
    expect(applyChanges(m, [{ seatId: "a", status: "held" }])).toBe(m);
    expect(applyChanges(m, [{ seatId: "ghost", status: "held" }])).toBe(m);
    expect(applyChanges(m, [{ seatId: "ghost", status: "held" }]).size).toBe(1);
  });

  it("a seat changed twice in one update ends at the last status", () => {
    const m = buildStatusMap([{ seatId: "a", status: "available" }]);
    const next = applyChanges(m, [
      { seatId: "a", status: "held" },
      { seatId: "a", status: "available" },
    ]);
    expect(next.get("a")).toBe("available");
  });

  it("only an available seat can display as selected", () => {
    expect(displayStatus("available", true)).toBe("selected");
    expect(displayStatus("held", true)).toBe("held");
    expect(displayStatus("available", false)).toBe("available");
  });
});
