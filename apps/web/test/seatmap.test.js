import { describe, it, expect } from "vitest";
import {
  boundsOf,
  fitBox,
  zoomAt,
  clampToContent,
  withAspect,
  panBy,
} from "../src/components/seatmap/viewport.js";
import { buildGrid, neighborOf } from "../src/components/seatmap/navigation.js";
import { hashString, posterFor, wrapTitle } from "../src/lib/poster.js";

const close = (a, b) => expect(a).toBeCloseTo(b, 6);

describe("viewport maths", () => {
  it("bounds points and grows them by a radius", () => {
    expect(
      boundsOf(
        [
          { x: 0, y: 0 },
          { x: 60, y: 30 },
        ],
        10,
      ),
    ).toEqual({ x: -10, y: -10, w: 80, h: 50 });
  });

  it("fits content into the element's aspect ratio without cropping, centred", () => {
    const wide = fitBox({ x: 0, y: 0, w: 100, h: 100 }, 2); // element twice as wide as tall
    expect(wide).toEqual({ x: -50, y: 0, w: 200, h: 100 });
    const tall = fitBox({ x: 0, y: 0, w: 100, h: 100 }, 0.5);
    expect(tall).toEqual({ x: 0, y: -50, w: 100, h: 200 });
  });

  it("zooming keeps the point under the cursor fixed", () => {
    const box = { x: 0, y: 0, w: 400, h: 200 };
    const z = zoomAt(box, 0.5, 100, 50, { minW: 10, maxW: 1000 });
    // The world point (100, 50) sat at 25% / 25% of the view before; it must still be there.
    close((100 - z.x) / z.w, 0.25);
    close((50 - z.y) / z.h, 0.25);
    expect(z.w).toBe(200);
  });

  it("zoom is clamped to the limits", () => {
    const box = { x: 0, y: 0, w: 400, h: 200 };
    expect(zoomAt(box, 0.01, 0, 0, { minW: 200, maxW: 800 }).w).toBe(200);
    expect(zoomAt(box, 10, 0, 0, { minW: 200, maxW: 800 }).w).toBe(800);
  });

  it("keeps the view centre inside the content when dragged too far", () => {
    const content = { x: 0, y: 0, w: 100, h: 100 };
    const dragged = panBy({ x: 0, y: 0, w: 50, h: 50 }, -1000, 0); // dragged far to the right
    const c = clampToContent(dragged, content);
    expect(c.x + c.w / 2).toBe(100);
  });

  it("changing aspect keeps the centre and width", () => {
    const b = withAspect({ x: 0, y: 0, w: 200, h: 100 }, 1);
    expect(b).toEqual({ x: 0, y: -50, w: 200, h: 200 });
  });
});

describe("keyboard seat navigation", () => {
  // Row A has 3 seats, row B (shorter, offset) has 2.
  const seats = [
    { seatId: "a1", rowLabel: "A", x: 0, y: 0 },
    { seatId: "a2", rowLabel: "A", x: 30, y: 0 },
    { seatId: "a3", rowLabel: "A", x: 60, y: 0 },
    { seatId: "b1", rowLabel: "B", x: 15, y: 30 },
    { seatId: "b2", rowLabel: "B", x: 45, y: 30 },
  ];
  const grid = buildGrid([...seats].reverse()); // input order must not matter

  it("starts at the top-left seat", () => {
    expect(grid.first).toBe("a1");
  });

  it("moves left/right within a row and stops at the ends", () => {
    expect(neighborOf(grid, "a2", "ArrowRight")).toBe("a3");
    expect(neighborOf(grid, "a3", "ArrowRight")).toBeNull();
    expect(neighborOf(grid, "a1", "ArrowLeft")).toBeNull();
    expect(neighborOf(grid, "a2", "Home")).toBe("a1");
    expect(neighborOf(grid, "a1", "End")).toBe("a3");
  });

  it("moves up/down to the nearest seat by x", () => {
    expect(neighborOf(grid, "a3", "ArrowDown")).toBe("b2");
    expect(neighborOf(grid, "b1", "ArrowUp")).toBe("a1");
    expect(neighborOf(grid, "b2", "ArrowDown")).toBeNull();
  });
});

describe("generated posters", () => {
  it("are deterministic per title", () => {
    expect(hashString("Demo Concert")).toBe(hashString("Demo Concert"));
    expect(posterFor("Demo Concert")).toEqual(posterFor("Demo Concert"));
  });

  it("wrap titles into short uppercase lines, with an ellipsis past the limit", () => {
    expect(wrapTitle("Demo Concert: Live at the Arena")).toEqual([
      "DEMO",
      "CONCERT:",
      "LIVE AT THE",
      "ARENA",
    ]);
    const long = wrapTitle("one two three four five six seven eight nine ten", 5, 2);
    expect(long).toHaveLength(2);
    expect(long[1].endsWith("…")).toBe(true);
  });

  it("never drops a single long word", () => {
    expect(wrapTitle("Supercalifragilistic")).toEqual(["SUPERCALIFRAGILISTIC"]);
  });
});
