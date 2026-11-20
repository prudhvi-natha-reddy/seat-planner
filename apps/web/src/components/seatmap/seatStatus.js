/**
 * Normalised seat state: Map<seatId, status>. A live update changes only the named entries, so a
 * seat component re-renders only when its own status changes.
 */
export function buildStatusMap(seats) {
  const map = new Map();
  for (const s of seats) map.set(s.seatId, s.status);
  return map;
}

/**
 * Returns a NEW map with the changes applied (immutable update keeps React.memo effective), or the
 * SAME map when nothing actually changed, so a no-op update re-renders nothing. Seats the map does
 * not know are ignored: an update can never grow the map beyond the event's seats.
 */
export function applyChanges(map, changes) {
  let next = null;
  for (const { seatId, status } of changes) {
    const current = (next ?? map).get(seatId);
    if (current === undefined || current === status) continue;
    next ??= new Map(map);
    next.set(seatId, status);
  }
  return next ?? map;
}

/** What the seat looks like to this user: server status unless they have it selected. */
export function displayStatus(serverStatus, isSelected) {
  return serverStatus === "available" && isSelected ? "selected" : serverStatus;
}
