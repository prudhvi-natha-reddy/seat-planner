import { describe, it, expect } from "vitest";
import { clockOffset, remainingMs, formatCountdown } from "../src/lib/clock.js";
import { keyForSelection } from "../src/lib/idempotency.js";

describe("clock offset and countdown", () => {
  it("estimates the server offset from the request midpoint", () => {
    // Request sent at 1000, answered at 1200 (client time); server said 6100 at that moment.
    expect(clockOffset(new Date(6100).toISOString(), 1000, 1200)).toBe(5000);
  });

  it("counts down in server time and never goes negative", () => {
    const expires = new Date(10_000).toISOString();
    expect(remainingMs(expires, 0, 4_000)).toBe(6_000);
    expect(remainingMs(expires, 2_000, 4_000)).toBe(4_000); // client clock 2 s behind the server
    expect(remainingMs(expires, 0, 20_000)).toBe(0);
  });

  it("formats as m:ss and rounds up so 0:00 only shows when time is really up", () => {
    expect(formatCountdown(300_000)).toBe("5:00");
    expect(formatCountdown(299_001)).toBe("5:00");
    expect(formatCountdown(61_000)).toBe("1:01");
    expect(formatCountdown(400)).toBe("0:01");
    expect(formatCountdown(0)).toBe("0:00");
  });
});

describe("idempotency key per hold attempt", () => {
  let n = 0;
  const makeKey = () => `key-${++n}`;

  it("keeps the key while the selection is the same (order does not matter)", () => {
    const first = keyForSelection(null, ["b", "a"], makeKey);
    const retry = keyForSelection(first, ["a", "b"], makeKey);
    expect(retry.key).toBe(first.key);
  });

  it("uses a new key when the selection changes", () => {
    const first = keyForSelection(null, ["a"], makeKey);
    const next = keyForSelection(first, ["a", "c"], makeKey);
    expect(next.key).not.toBe(first.key);
  });

  it("generates real random keys by default", () => {
    const a = keyForSelection(null, ["a"]);
    const b = keyForSelection(null, ["a"]);
    expect(a.key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(a.key).not.toBe(b.key);
  });
});
