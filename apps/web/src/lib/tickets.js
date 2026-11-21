/**
 * Tickets (newest first, as the API returns them) grouped per event, events in order of their date:
 * upcoming shows first, the soonest at the top; past shows after them, the latest first.
 */
export function groupByEvent(tickets, now = Date.now()) {
  const groups = new Map();
  for (const t of tickets) {
    const id = t.event?._id ?? "unknown";
    if (!groups.has(id)) groups.set(id, { event: t.event, tickets: [] });
    groups.get(id).tickets.push(t);
  }
  const startOf = (g) => (g.event ? Date.parse(g.event.startsAt) : 0);
  const upcoming = [...groups.values()].filter((g) => startOf(g) >= now);
  const past = [...groups.values()].filter((g) => startOf(g) < now);
  upcoming.sort((a, b) => startOf(a) - startOf(b));
  past.sort((a, b) => startOf(b) - startOf(a));
  for (const g of [...upcoming, ...past]) {
    g.tickets.sort(
      (a, b) =>
        `${a.seat?.rowLabel}`.localeCompare(`${b.seat?.rowLabel}`) ||
        (a.seat?.seatNumber ?? 0) - (b.seat?.seatNumber ?? 0),
    );
  }
  return { upcoming, past };
}

export const seatLabel = (t) =>
  t.seat ? `Row ${t.seat.rowLabel} · Seat ${t.seat.seatNumber}` : "Seat";
