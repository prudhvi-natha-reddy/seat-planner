import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { applyEntry } from "../lib/liveSeats.js";
import { keys, seatJournal } from "./hooks.js";
import { acquireSocket, releaseSocket } from "./socket.js";

/**
 * Keeps the cached seats of one event live. Returns true while the live feed is connected.
 *
 * On every connect, including each reconnect, it joins the event's room. The join reply carries the
 * current held/sold seats, read on the server AFTER joining, which repairs anything missed while
 * disconnected. From then on each "seats:update" is applied to the cache as it arrives.
 */
export function useLiveSeats(eventId) {
  const qc = useQueryClient();
  const [liveFor, setLiveFor] = useState(null);

  useEffect(() => {
    if (!eventId) return undefined;
    const socket = acquireSocket();
    let mounted = true;

    const apply = (entry) => {
      seatJournal.record(eventId, entry); // replayed on top of a seats request still in flight
      qc.setQueryData(keys.seats(eventId), (data) => (data ? applyEntry(data, entry) : data));
    };
    const onUpdate = (msg) => {
      if (msg.eventId === eventId) apply({ changes: msg.changes });
    };
    const join = async () => {
      try {
        const reply = await socket.timeout(10_000).emitWithAck("event:join", { eventId });
        if (!mounted || !reply.ok) return;
        apply({ statuses: reply.statuses });
        setLiveFor(eventId);
      } catch {
        // No reply in time: the seats still load over HTTP, and the next reconnect joins again.
      }
    };
    const onDisconnect = () => setLiveFor(null);

    socket.on("connect", join);
    socket.on("disconnect", onDisconnect);
    socket.on("seats:update", onUpdate);
    if (socket.connected) join();
    return () => {
      mounted = false;
      socket.off("connect", join);
      socket.off("disconnect", onDisconnect);
      socket.off("seats:update", onUpdate);
      // Only when connected: Socket.io would otherwise queue it and send it after the next connect.
      if (socket.connected) socket.emit("event:leave", { eventId });
      releaseSocket();
    };
  }, [eventId, qc]);

  return liveFor === eventId;
}

/**
 * While an order is on hold, listen for the server's private "your hold expired" message and refetch
 * the order at once. The order page also polls near the deadline, as a fallback for when the socket
 * is down.
 */
export function useHoldExpired(orderId, enabled) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled || !orderId) return undefined;
    const socket = acquireSocket();
    const onExpired = (msg) => {
      if (msg.orderId === orderId) qc.invalidateQueries({ queryKey: keys.order(orderId) });
    };
    socket.on("hold:expired", onExpired);
    return () => {
      socket.off("hold:expired", onExpired);
      releaseSocket();
    };
  }, [orderId, enabled, qc]);
}
