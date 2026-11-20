/**
 * Keyboard navigation for the seat map ("roving tabindex"). Only ONE seat is in the Tab order;
 * arrow keys move between seats. Without this, a 2,000-seat map would be 2,000 Tab stops.
 */
export const NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/** Rows top to bottom, seats left to right; `index` maps seatId -> [row, col]. */
export function buildGrid(seats) {
  const byRow = new Map();
  for (const s of seats) {
    if (!byRow.has(s.rowLabel)) byRow.set(s.rowLabel, []);
    byRow.get(s.rowLabel).push(s);
  }
  const rows = [...byRow.values()]
    .map((row) => row.sort((a, b) => a.x - b.x))
    .sort((a, b) => a[0].y - b[0].y);
  const index = new Map();
  rows.forEach((row, r) => row.forEach((s, c) => index.set(s.seatId, [r, c])));
  return { rows, index, first: rows[0]?.[0]?.seatId ?? null };
}

/** The seat reached from `seatId` by `key`, or null at an edge. Up/down picks the nearest x. */
export function neighborOf(grid, seatId, key) {
  const pos = grid.index.get(seatId);
  if (!pos) return null;
  const [r, c] = pos;
  const row = grid.rows[r];
  switch (key) {
    case "ArrowLeft":
      return row[c - 1]?.seatId ?? null;
    case "ArrowRight":
      return row[c + 1]?.seatId ?? null;
    case "Home":
      return row[0].seatId;
    case "End":
      return row[row.length - 1].seatId;
    case "ArrowUp":
    case "ArrowDown": {
      const target = grid.rows[r + (key === "ArrowUp" ? -1 : 1)];
      if (!target) return null;
      const x = row[c].x;
      let best = target[0];
      for (const s of target) if (Math.abs(s.x - x) < Math.abs(best.x - x)) best = s;
      return best.seatId;
    }
    default:
      return null;
  }
}
