/**
 * Seat-map generator, shared by the API (which saves the seats) and the organizer UI (which draws a
 * live preview while the organizer types), so the preview is exactly what gets saved.
 */
/** Grid units between neighbouring seats / between sections. The frontend scales these. */
export const SEAT_SPACING = 30;
export const SECTION_GAP = 60;

/** 0 -> "A", 25 -> "Z", 26 -> "AA", 27 -> "AB" (bijective base-26, like spreadsheet columns). */
export function rowLabel(index) {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

/**
 * Pure function: no database access, so it is trivial to unit test.
 * Sections are stacked top to bottom in the order given; row labels continue across sections.
 * @param {{ eventId: any, sections: { sectionId: any, rows: number, seatsPerRow: number }[] }} input
 * @returns {{ eventId: any, sectionId: any, rowLabel: string, seatNumber: number, x: number, y: number }[]}
 */
export function generateSeats({ eventId, sections }) {
  const seats = [];
  let offsetY = 0;
  // Row labels continue across sections (A-J, then K-T ...) so (eventId, rowLabel, seatNumber)
  // stays unique event-wide, matching the unique index.
  let rowIndex = 0;
  for (const { sectionId, rows, seatsPerRow } of sections) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < seatsPerRow; c++) {
        seats.push({
          eventId,
          sectionId,
          rowLabel: rowLabel(rowIndex + r),
          seatNumber: c + 1,
          x: c * SEAT_SPACING,
          y: offsetY + r * SEAT_SPACING,
        });
      }
    }
    rowIndex += rows;
    offsetY += rows * SEAT_SPACING + SECTION_GAP;
  }
  return seats;
}
