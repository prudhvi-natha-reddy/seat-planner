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
  if (!roles.includes(me.role) && me.role !== "admin") {
    return (
      <Empty title="Not for this account">
        This page is for {roles.join(" and ")} accounts. You are logged in as a {me.role}.
      </Empty>
    );
  }
  return children;
}
