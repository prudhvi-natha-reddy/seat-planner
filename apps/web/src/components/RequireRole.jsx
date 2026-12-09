import { Navigate, useLocation } from "react-router-dom";
import { useMe } from "../api/hooks.js";
import { Empty, Skeleton } from "./ui.jsx";

/**
 * Page guard for the UI only: it decides what to SHOW. The API enforces roles and ownership on
 * every request regardless, so hiding a page is a convenience, never the security boundary.
 */
export function RequireRole({ roles, children }) {
  const { data: me, isPending } = useMe();
  const location = useLocation();
  if (isPending) return <Skeleton className="h-64" />;
  if (!me)
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (!roles.includes(me.role)) {
    return (
      <Empty title="Not for this account">
        This page is for {roles.join(" and ")} accounts. You are logged in as a {me.role}.
      </Empty>
    );
  }
  return children;
}

/**
 * Gate pages (My gates, Scanner): a `user` account that an organizer has added to at least one
 * event's staff list. `/me` says how many (`gate.events`). UI only: the API checks the assignment
 * on every gate request.
 */
export function RequireGate({ children }) {
  return (
    <RequireRole roles={["user"]}>
      <GateCheck>{children}</GateCheck>
    </RequireRole>
  );
}

function GateCheck({ children }) {
  const { data: me } = useMe();
  if (!(me?.gate?.events > 0)) {
    return (
      <Empty title="No gates yet">
        You are not on any event&apos;s staff list. An organizer can add you to their event by your
        email address.
      </Empty>
    );
  }
  return children;
}
