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

  it("prunes seats that are no longer available", () => {
    ["a", "b"].forEach((id) => store().toggle(id));
    store().pruneUnavailable((id) => (id === "a" ? "held" : "available"));
    expect([...store().selected]).toEqual(["b"]);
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

  it("only an available seat can display as selected", () => {
    expect(displayStatus("available", true)).toBe("selected");
    expect(displayStatus("held", true)).toBe("held");
    expect(displayStatus("available", false)).toBe("available");
  });
});
