import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useMe, useAuthMutation } from "../api/hooks.js";
import { PAGES, isActive, navFor } from "../navigation/navConfig.js";
import { closeOnLinkClick } from "../navigation/menu.js";
import { IconClose, IconMenu, Logo } from "./icons.jsx";

/** While `open`: Escape, or a press outside `ref`, closes it. */
function useDismiss(open, setOpen, ref) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    const onDown = (e) => !ref.current?.contains(e.target) && setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open, setOpen, ref]);
}

/** Links for pages (navigation/navConfig.js); the current one is underlined and aria-current. */
function NavLinks({ pages, pathname, vertical }) {
  return pages.map((page) => {
    const active = isActive(page, pathname);
    const look =
      page === PAGES.register
        ? "btn btn-primary btn-sm"
        : `btn btn-ghost btn-sm ${active ? "underline" : ""}`;
    return (
      <Link
        key={page.path}
        to={page.path}
        aria-current={active ? "page" : undefined}
        className={`${look} ${vertical ? "justify-start" : ""}`}
      >
        {page.label}
      </Link>
    );
  });
}

function Who({ me }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-ink bg-mustard font-mono text-xs">
        {me.name.slice(0, 1).toUpperCase()}
      </span>
      <span className="max-w-40 truncate">{me.name}</span>
      <span className="label-caps rounded border border-ink/30 px-1.5 py-0.5">{me.role}</span>
    </span>
  );
}

function LogoutButton({ onLogout, loggingOut, vertical }) {
  return (
    <button
      className={`btn btn-secondary btn-sm ${vertical ? "justify-start" : ""}`}
      onClick={onLogout}
      disabled={loggingOut}
    >
      {loggingOut ? "Logging out…" : "Log out"}
    </button>
  );
}

/** Desktop: the account button opens a small menu (Profile, Log out). */
function ProfileMenu({ me, pages, pathname, onLogout, loggingOut }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, setOpen, ref);
  useEffect(() => setOpen(false), [pathname]);
  return (
    <div ref={ref} className="relative">
      <button
        className="btn btn-ghost btn-sm"
        aria-expanded={open}
        aria-controls="profile-menu"
        aria-label={`Account menu for ${me.name}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Who me={me} />
      </button>
      {open && (
        <div
          id="profile-menu"
          onClick={closeOnLinkClick(setOpen)}
          className="absolute right-0 z-50 mt-2 flex w-56 animate-rise flex-col gap-1 rounded-xl border-2 border-ink bg-paper-light p-2 shadow-print"
        >
          <NavLinks pages={pages} pathname={pathname} vertical />
          <LogoutButton onLogout={onLogout} loggingOut={loggingOut} vertical />
        </div>
      )}
    </div>
  );
}

/**
 * Upgrade U2: the items come from navFor(me) (navigation/navConfig.js), one list for desktop and
 * mobile. Desktop puts the account pages in a menu; the mobile menu lists everything.
 */
function NavItems({ me, pathname, onLogout, loggingOut, vertical }) {
  const { main, account } = navFor(me);
  return (
    <>
      <NavLinks pages={main} pathname={pathname} vertical={vertical} />
      {!me && <NavLinks pages={account} pathname={pathname} vertical={vertical} />}
      {me && vertical && (
        <>
          <span className="mt-2 border-t-2 border-ink/10 px-2 pt-3">
            <Who me={me} />
          </span>
          <NavLinks pages={account} pathname={pathname} vertical />
          <LogoutButton onLogout={onLogout} loggingOut={loggingOut} vertical />
        </>
      )}
      {me && !vertical && (
        <ProfileMenu
          me={me}
          pages={account}
          pathname={pathname}
          onLogout={onLogout}
          loggingOut={loggingOut}
        />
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
  // mobile menu closes on navigation, Escape, a tap outside it, or a tap on one of its links (even
  // the current page's, which does not change the pathname).
  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
  }, [pathname]);
  useDismiss(menuOpen, setMenuOpen, menuRef);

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
            <NavItems
              me={me}
              pathname={pathname}
              onLogout={onLogout}
              loggingOut={logout.isPending}
            />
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
            onClick={closeOnLinkClick(setMenuOpen)}
            className="flex flex-col gap-2 border-t-2 border-ink bg-paper-light px-4 py-4 animate-rise md:hidden"
          >
            <NavItems
              me={me}
              pathname={pathname}
              onLogout={onLogout}
              loggingOut={logout.isPending}
              vertical
            />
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
