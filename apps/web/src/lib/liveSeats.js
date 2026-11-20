import { applyChanges } from "../components/seatmap/seatStatus.js";

/**
 * The browser's copy of an event's seats, split in two because the halves change at different rates:
 *   seats:  positions and labels. Fixed once the event is published.
 *   status: Map<seatId, "available" | "held" | "sold">. Changes whenever anyone holds or releases.
 * Live updates replace only `status`, so the 2,000-seat array keeps its identity: the seat map never
 * redoes its layout work (grid, bounds, row labels), and only the <Seat>s whose status changed
 * re-render.
 *
 * @param {{ eventId: string, seats: Array<{ seatId: string, status: string }> }} snapshot
 */
export function toSeatState({ eventId, seats }) {
  const status = new Map();
  const layout = seats.map(({ status: s, ...seat }) => {
    status.set(seat.seatId, s);
    return seat;
  });
  return { eventId, seats: layout, status };
}

/**
 * Applies one live entry, which is either
 *   { changes: [{ seatId, status }] }      a "seats:update" batch, or
 *   { statuses: { [seatId]: status } }     a join reply: the full picture (unlisted seats are free).
 * Both say what a seat IS now, never what changed by how much, so applying one twice is harmless.
 */
export function applyEntry(state, entry) {
  if (entry.statuses) {
    const status = new Map();
    for (const s of state.seats) status.set(s.seatId, entry.statuses[s.seatId] ?? "available");
    return { ...state, status };
  }
  const status = applyChanges(state.status, entry.changes);
  return status === state.status ? state : { ...state, status };
}

/**
 * Solves the snapshot race. A seats request is in flight; a live update arrives and is applied to
 * the cache; then the response lands and overwrites it with OLDER data (the server read it before
 * that change). So while a request for an event is in flight, live entries are also written down
 * here and replayed on top of the response when it lands.
 *
 * Entries that arrived before the request was sent need no replay: the server broadcasts only after
 * a change commits, so the later read already includes them.
 *
 * Memory: entries exist only while at least one request for that event is in flight. The last
 * request to finish deletes them.
 */
export function createSeatJournal() {
  /** @type {Map<string, { open: number, entries: object[] }>} */
  const byEvent = new Map();
  return {
    /** Call just before sending the request. Returns a mark for replay(). */
    begin(eventId) {
      let journal = byEvent.get(eventId);
      if (!journal) byEvent.set(eventId, (journal = { open: 0, entries: [] }));
      journal.open += 1;
      return journal.entries.length;
    },
    /** Writes the entry down only if a request for this event is in flight. */
    record(eventId, entry) {
      byEvent.get(eventId)?.entries.push(entry);
    },
    /** The response, with every entry recorded since `mark` applied in arrival order. */
    replay(eventId, mark, state) {
      const entries = byEvent.get(eventId)?.entries ?? [];
      return entries.slice(mark).reduce(applyEntry, state);
    },
    /** Call when the request settles, success or failure. */
    end(eventId) {
      const journal = byEvent.get(eventId);
      if (journal && --journal.open <= 0) byEvent.delete(eventId);
    },
    /** Events with a request in flight (tests). */
    size: () => byEvent.size,
  };
}
