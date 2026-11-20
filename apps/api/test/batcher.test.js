import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { createSeatBatcher } from "../src/modules/realtime/batcher.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const setup = (send = vi.fn()) => ({ send, batcher: createSeatBatcher({ intervalMs: 100, send }) });

describe("createSeatBatcher", () => {
  it("sends one batch per event, intervalMs after the first change", () => {
    const { send, batcher } = setup();
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    vi.advanceTimersByTime(60);
    batcher.add("e1", [{ seatId: "b", status: "held" }]); // same window: does not restart the clock
    vi.advanceTimersByTime(39);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("e1", [
      { seatId: "a", status: "held" },
      { seatId: "b", status: "held" },
    ]);
  });

  it("keeps only the newest status per seat within a window", () => {
    const { send, batcher } = setup();
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    batcher.add("e1", [{ seatId: "a", status: "available" }]);
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledWith("e1", [{ seatId: "a", status: "available" }]);
  });

  it("sends each event separately", () => {
    const { send, batcher } = setup();
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    batcher.add("e2", [{ seatId: "x", status: "held" }]);
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map((c) => c[0]).sort()).toEqual(["e1", "e2"]);
  });

  it("leaves nothing behind when idle: no buffer, no timer", () => {
    const { batcher } = setup();
    expect(vi.getTimerCount()).toBe(0);
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    batcher.add("e1", []); // empty changes never arm anything extra
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(100);
    expect(batcher.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("puts changes made during a send into the next batch", () => {
    const calls = [];
    const batcher = createSeatBatcher({
      intervalMs: 100,
      send: (eventId, changes) => {
        calls.push(changes);
        if (calls.length === 1) batcher.add("e1", [{ seatId: "b", status: "held" }]);
      },
    });
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    vi.advanceTimersByTime(100);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(calls).toEqual([[{ seatId: "a", status: "held" }], [{ seatId: "b", status: "held" }]]);
  });

  it("one event failing to send does not drop the others", () => {
    const send = vi.fn((eventId) => {
      if (eventId === "e1") throw new Error("boom");
    });
    const { batcher } = setup(send);
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    batcher.add("e2", [{ seatId: "x", status: "held" }]);
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledWith("e2", [{ seatId: "x", status: "held" }]);
  });

  it("flushNow sends immediately; close drops pending changes and the timer", () => {
    const { send, batcher } = setup();
    batcher.add("e1", [{ seatId: "a", status: "held" }]);
    batcher.flushNow();
    expect(send).toHaveBeenCalledOnce();

    batcher.add("e1", [{ seatId: "b", status: "held" }]);
    batcher.close();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(500);
    expect(send).toHaveBeenCalledOnce();
    expect(batcher.size()).toBe(0);
  });
});
