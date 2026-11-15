import { Link, Outlet, useNavigate } from "react-router-dom";
import { useMe, useAuthMutation } from "../api/hooks.js";

export function Layout() {
  const { data: me } = useMe();
  const logout = useAuthMutation("/auth/logout");
  const nav = useNavigate();
  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="border-b border-gray-200 bg-white">
        <nav className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <Link to="/" className="text-lg font-semibold">
            Seat Planner
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {me ? (
              <>
                <span className="text-gray-600">
                  {me.name}{" "}
                  <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs">{me.role}</span>
                </span>
                <button
                  className="btn-sm"
                  onClick={() => logout.mutate(undefined, { onSuccess: () => nav("/") })}
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="btn-sm">
                  Log in
                </Link>
                <Link to="/register" className="btn-sm">
                  Register
                </Link>
              </>
            )}
          </div>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
