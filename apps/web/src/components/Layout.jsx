import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useMe, useAuthMutation } from "../api/hooks.js";
import { IconClose, IconMenu, Logo } from "./icons.jsx";

function NavItems({ me, onLogout, loggingOut, vertical }) {
  const linkClass = ({ isActive }) =>
    `btn btn-ghost btn-sm ${isActive ? "underline" : ""} ${vertical ? "justify-start" : ""}`;
  return (
    <>
      <NavLink to="/" end className={linkClass}>
        Shows
      </NavLink>
      {me?.role === "user" && (
        <>
          <NavLink to="/tickets" className={linkClass}>
            My tickets
          </NavLink>
          <NavLink to="/apply" className={linkClass}>
            Organize
          </NavLink>
        </>
      )}
      {me?.role === "organizer" && (
        <NavLink to="/organizer" className={linkClass}>
          My events
        </NavLink>
      )}
      {me?.role === "admin" && (
        <NavLink to="/admin" className={linkClass}>
          Admin
        </NavLink>
      )}
      {me?.role === "user" && me.gate?.events > 0 && (
        <NavLink to="/staff" className={linkClass}>
          My gates
        </NavLink>
      )}
      {me ? (
        <>
          <span className="flex items-center gap-2 px-2 text-sm font-semibold">
            <span className="grid h-8 w-8 place-items-center rounded-full border-2 border-ink bg-mustard font-mono text-xs">
              {me.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="max-w-40 truncate">{me.name}</span>
            <span className="label-caps rounded border border-ink/30 px-1.5 py-0.5">{me.role}</span>
          </span>
          <button className="btn btn-secondary btn-sm" onClick={onLogout} disabled={loggingOut}>
            {loggingOut ? "Logging out…" : "Log out"}
          </button>
        </>
      ) : (
        <>
          <NavLink to="/login" className={linkClass}>
            Log in
          </NavLink>
          <Link to="/register" className="btn btn-primary btn-sm">
            Sign up
          </Link>
        </>
      )}
    </>
  );
}

export function Layout() {
  const { data: me } = useMe();
  const logout = useAuthMutation("/auth/logout");
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  // A new page starts at the top (React Router keeps the old scroll position otherwise), and the
  // mobile menu closes on navigation, Escape, or a tap outside it.
  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => e.key === "Escape" && setMenuOpen(false);
    const onDown = (e) => !menuRef.current?.contains(e.target) && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [menuOpen]);

  const onLogout = () => logout.mutate(undefined, { onSuccess: () => nav("/") });

  return (
    <div className="flex min-h-svh flex-col overflow-x-clip">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-paper"
      >
        Skip to content
      </a>
      <header ref={menuRef} className="sticky top-0 z-40 border-b-2 border-ink bg-paper">
        <nav
          className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6"
          aria-label="Main"
        >
          <Link to="/" className="group flex items-center gap-2" aria-label="Seat Planner home">
            <span className="transition-transform duration-200 group-hover:-rotate-12">
              <Logo />
            </span>
            <span className="headline text-[1.7rem] leading-none">
              Seat<span className="text-tomato">/</span>Planner
            </span>
          </Link>
          <div className="hidden items-center gap-1 md:flex">
            <NavItems me={me} onLogout={onLogout} loggingOut={logout.isPending} />
          </div>
          <button
            className="btn btn-secondary btn-icon md:hidden"
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? <IconClose /> : <IconMenu />}
          </button>
        </nav>
        {menuOpen && (
          <div
            id="mobile-menu"
            className="flex flex-col gap-2 border-t-2 border-ink bg-paper-light px-4 py-4 animate-rise md:hidden"
          >
            <NavItems me={me} onLogout={onLogout} loggingOut={logout.isPending} vertical />
          </div>
        )}
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <Outlet />
      </main>

      <footer className="border-t-2 border-ink">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-6 font-mono text-xs text-ink-muted sm:flex-row sm:justify-between sm:px-6">
          <span>SEAT/PLANNER · pick it, hold it, nobody else gets it.</span>
          <span>Portfolio project · test mode, no real payments.</span>
        </div>
      </footer>
    </div>
  );
}
