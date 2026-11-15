/**
 * Normalised seat state: Map<seatId, status>. A socket update (Phase 5) will change only the named
 * entries, so a seat component re-renders only when its own status changes.
 */
export function buildStatusMap(seats) {
  const map = new Map();
  for (const s of seats) map.set(s.seatId, s.status);
  return map;
}

/** Returns a NEW map with the changes applied (immutable update keeps React.memo effective). */
export function applyChanges(map, changes) {
  const next = new Map(map);
  for (const { seatId, status } of changes) next.set(seatId, status);
  return next;
}

/** What the seat looks like to this user: server status unless they have it selected. */
export function displayStatus(serverStatus, isSelected) {
  return serverStatus === "available" && isSelected ? "selected" : serverStatus;
}
