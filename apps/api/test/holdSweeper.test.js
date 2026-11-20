import { describe, it, expect, vi, afterEach } from "vitest";
import { startHoldSweeper } from "../src/modules/holds/holdSweeper.js";

afterEach(() => vi.useRealTimers());

describe("startHoldSweeper", () => {
  it("sweeps on every interval and stops cleanly", async () => {
    vi.useFakeTimers();
    const sweep = vi.fn(async () => 0);
    const sweeper = startHoldSweeper({ intervalMs: 1000, sweep });
    await vi.advanceTimersByTimeAsync(3500);
    expect(sweep).toHaveBeenCalledTimes(3);
    await sweeper.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sweep).toHaveBeenCalledTimes(3);
  });

  it("never overlaps a slow sweep, and stop() waits for it to finish", async () => {
    vi.useFakeTimers();
    let finished = false;
    const sweep = vi.fn(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            finished = true;
            resolve(0);
          }, 2500),
        ),
    );
    const sweeper = startHoldSweeper({ intervalMs: 1000, sweep });
    await vi.advanceTimersByTimeAsync(2000); // ticks at 1s and 2s; the first sweep is still running
    expect(sweep).toHaveBeenCalledTimes(1);
    const stopping = sweeper.stop();
    await vi.advanceTimersByTimeAsync(2000);
    await stopping;
    expect(finished).toBe(true);
  });

  it("keeps running after a failed sweep", async () => {
    vi.useFakeTimers();
    const sweep = vi.fn().mockRejectedValueOnce(new Error("db blip")).mockResolvedValue(0);
    const sweeper = startHoldSweeper({ intervalMs: 1000, sweep });
    await vi.advanceTimersByTimeAsync(2500);
    expect(sweep).toHaveBeenCalledTimes(2);
    await sweeper.stop();
  });
});
