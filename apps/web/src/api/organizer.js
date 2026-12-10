import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { get, post, patch, del } from "./client.js";
import { keys } from "./hooks.js";

export const orgKeys = {
  myEvents: ["my-events"],
  staff: (eventId) => ["event-staff", eventId],
  assignments: ["my-assignments"],
  summary: ["organizer-summary"],
};

export const useMyEvents = () =>
  useQuery({ queryKey: orgKeys.myEvents, queryFn: () => get("/me/events?limit=50") });

/** Upgrade U2 (D9): the Dashboard numbers, over the organizer's own events. */
export const useOrganizerSummary = () =>
  useQuery({
    queryKey: orgKeys.summary,
    queryFn: async () => (await get("/me/organizer/summary")).summary,
  });

export const useMyAssignments = () =>
  useQuery({ queryKey: orgKeys.assignments, queryFn: () => get("/me/assignments") });

/** Everything an organizer edit can change: the event, its seats, "my events" and the Dashboard. */
function useRefresh(eventId) {
  const qc = useQueryClient();
  return (id = eventId) => {
    qc.invalidateQueries({ queryKey: keys.event(id) });
    qc.invalidateQueries({ queryKey: keys.seats(id) });
    qc.invalidateQueries({ queryKey: orgKeys.myEvents });
    qc.invalidateQueries({ queryKey: orgKeys.summary });
  };
}

/** Creates the event (no id yet) or updates it. */
export function useSaveEvent(eventId) {
  const refresh = useRefresh(eventId);
  return useMutation({
    mutationFn: (body) => (eventId ? patch(`/events/${eventId}`, body) : post("/events", body)),
    onSuccess: ({ event }) => refresh(event._id),
  });
}

export function useAddTier(eventId) {
  const refresh = useRefresh(eventId);
  return useMutation({
    mutationFn: (body) => post(`/events/${eventId}/sections`, body),
    onSuccess: () => refresh(),
  });
}

export function useUpdateTier(eventId) {
  const refresh = useRefresh(eventId);
  return useMutation({
    mutationFn: ({ sectionId, ...body }) => patch(`/events/${eventId}/sections/${sectionId}`, body),
    onSuccess: () => refresh(),
  });
}

export function useDeleteTier(eventId) {
  const refresh = useRefresh(eventId);
  return useMutation({
    mutationFn: (sectionId) => del(`/events/${eventId}/sections/${sectionId}`),
    onSuccess: () => refresh(),
  });
}

export function useGenerateSeatMap(eventId) {
  const refresh = useRefresh(eventId);
  return useMutation({
    mutationFn: (sections) => post(`/events/${eventId}/seat-map`, { sections }),
    onSuccess: () => refresh(),
  });
}

export function usePublishEvent(eventId) {
  const refresh = useRefresh(eventId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => post(`/events/${eventId}/publish`),
    onSuccess: () => {
      refresh();
      qc.invalidateQueries({ queryKey: ["events"] }); // the public list now includes it
    },
  });
}

export const useEventStaff = (eventId) =>
  useQuery({
    queryKey: orgKeys.staff(eventId),
    queryFn: () => get(`/events/${eventId}/staff`),
    enabled: !!eventId,
  });

export function useAssignStaff(eventId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email) => post(`/events/${eventId}/staff`, { email }),
    onSuccess: () => qc.invalidateQueries({ queryKey: orgKeys.staff(eventId) }),
  });
}

export function useUnassignStaff(eventId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (staffId) => del(`/events/${eventId}/staff/${staffId}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: orgKeys.staff(eventId) }),
  });
}

/** Totals, sales by IST day and per-section occupancy and revenue (owner only). */
export const useEventAnalytics = (eventId) =>
  useQuery({
    queryKey: ["event-analytics", eventId],
    queryFn: () => get(`/events/${eventId}/analytics`),
    enabled: !!eventId,
  });
