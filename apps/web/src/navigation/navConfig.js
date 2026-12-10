/**
 * Upgrade U2: what the navigation shows, as pure data and functions (unit-tested, D32).
 *
 * PAGES is the one list of pages the navigation links to. App.jsx guards each of these routes with
 * the same `access`, so a link can never point at a page its reader is refused (or at a page that
 * does not exist: D11, no placeholder links). The API still checks every request; this only
 * decides what to show.
 */

/** @typedef {"public" | "gate" | string[]} Access  "gate": a `user` with at least one gate. */
/**
 * @typedef {object} Page
 * @property {string} path
 * @property {string} label
 * @property {Access} access
 * @property {(pathname: string) => boolean} [match] which locations count as this page (default:
 *   the path itself and anything below it)
 */

export const SIGNED_IN = ["user", "organizer", "admin"];

const exactly = (path) => (pathname) => pathname === path;
const below = (path) => (pathname) => pathname === path || pathname.startsWith(`${path}/`);
/** A per-event analytics page: /organizer/events/:id/analytics. */
const eventAnalytics = (pathname) => /^\/organizer\/events\/[^/]+\/analytics\/?$/.test(pathname);

/** @type {Record<string, Page>} */
export const PAGES = {
  shows: { path: "/", label: "Shows", access: "public", match: exactly("/") },
  tickets: { path: "/tickets", label: "My tickets", access: ["user"] },
  apply: { path: "/apply", label: "Organize", access: ["user", "organizer"] },
  gates: { path: "/staff", label: "My gates", access: "gate" },
  dashboard: {
    path: "/organizer",
    label: "Dashboard",
    access: ["organizer"],
    match: exactly("/organizer"),
  },
  myEvents: {
    path: "/organizer/events",
    label: "My events",
    access: ["organizer"],
    // The event editor lives below it; an event's analytics belong to Analytics.
    match: (p) => below("/organizer/events")(p) && !eventAnalytics(p),
  },
  analytics: {
    path: "/organizer/analytics",
    label: "Analytics",
    access: ["organizer"],
    match: (p) => below("/organizer/analytics")(p) || eventAnalytics(p),
  },
  admin: { path: "/admin", label: "Admin", access: ["admin"] },
  profile: { path: "/profile", label: "Profile", access: SIGNED_IN },
  login: { path: "/login", label: "Log in", access: "public" },
  register: { path: "/register", label: "Sign up", access: "public" },
};

/**
 * Who is reading: "anonymous", "gate" (a `user` with at least one active gate assignment, from
 * `/me`'s gate.events), or the account's role.
 */
export function audienceOf(me) {
  if (!me) return "anonymous";
  if (me.role === "user" && me.gate?.events > 0) return "gate";
  return me.role;
}

/** May this account open the page? Same rule as the route guard in App.jsx. */
export function canOpen(page, me) {
  if (page.access === "public") return true;
  if (!me) return false;
  if (page.access === "gate") return me.role === "user" && me.gate?.events > 0;
  return page.access.includes(me.role);
}

const MAIN = {
  anonymous: ["shows"],
  user: ["shows", "tickets", "apply"],
  gate: ["shows", "tickets", "apply", "gates"],
  organizer: ["shows", "dashboard", "myEvents", "analytics"],
  admin: ["shows", "admin"],
};

/**
 * The navigation for this account: `main` links, and `account` links for the profile menu (Log out
 * is an action next to them, not a page). An unknown role (an account not yet migrated, see
 * docs/migrations.md) gets only what every signed-in account may open.
 * @returns {{ audience: string, main: Page[], account: Page[] }}
 */
export function navFor(me) {
  const audience = audienceOf(me);
  const main = (MAIN[audience] ?? ["shows"]).map((key) => PAGES[key]);
  const account = me ? [PAGES.profile] : [PAGES.login, PAGES.register];
  return { audience, main, account };
}

/** Is this page the one being shown at `pathname`? (Drives aria-current="page".) */
export function isActive(page, pathname) {
  return (page.match ?? below(page.path))(pathname);
}

/** A page's path as a child route of the layout ("/organizer/events" -> "organizer/events"). */
export const routePath = (page) => page.path.replace(/^\//, "");
