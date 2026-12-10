// Upgrade U2 (D8-D11): the navigation for every audience, and that every item leads to a page that
// exists and admits that audience. Pure functions plus a read of App.jsx's routes (no rendering:
// D32 keeps component tests out until rendering libraries are approved).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PAGES,
  SIGNED_IN,
  audienceOf,
  canOpen,
  isActive,
  navFor,
  routePath,
} from "../src/navigation/navConfig.js";
import { closeOnLinkClick } from "../src/navigation/menu.js";

const ME = {
  anonymous: null,
  user: { name: "U", role: "user", gate: { events: 0 } },
  gate: { name: "G", role: "user", gate: { events: 2 } },
  organizer: { name: "O", role: "organizer", gate: { events: 0 } },
  admin: { name: "A", role: "admin", gate: { events: 0 } },
};
const AUDIENCES = Object.keys(ME);
const labels = (pages) => pages.map((p) => p.label);
const keyOf = (page) => Object.keys(PAGES).find((k) => PAGES[k] === page);

const APP = readFileSync(fileURLToPath(new URL("../src/App.jsx", import.meta.url)), "utf8");

describe("navFor: what each audience sees", () => {
  it("lists exactly these items, in this order", () => {
    const expected = {
      anonymous: [["Shows"], ["Log in", "Sign up"]],
      user: [["Shows", "My tickets", "Organize"], ["Profile"]],
      gate: [["Shows", "My tickets", "Organize", "My gates"], ["Profile"]],
      organizer: [["Shows", "Dashboard", "My events", "Analytics"], ["Profile"]],
      admin: [["Shows", "Admin"], ["Profile"]],
    };
    for (const who of AUDIENCES) {
      const nav = navFor(ME[who]);
      expect(nav.audience, who).toBe(who);
      expect([labels(nav.main), labels(nav.account)], who).toEqual(expected[who]);
    }
  });

  it("every item is a page this audience may open (no link to a refused page)", () => {
    let checked = 0;
    for (const who of AUDIENCES) {
      const { main, account } = navFor(ME[who]);
      for (const page of [...main, ...account]) {
        expect(canOpen(page, ME[who]), `${who} -> ${page.path}`).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBe(20);
  });

  it("D11: every item is a known page with its own route in App.jsx, guarded by that page's access", () => {
    const linked = new Set(
      AUDIENCES.flatMap((w) => [...navFor(ME[w]).main, ...navFor(ME[w]).account]),
    );
    for (const page of linked) {
      const key = keyOf(page);
      expect(key, page.path).toBeDefined();
      if (page === PAGES.shows) {
        expect(APP).toContain("<Route index element={<EventList />} />");
        continue;
      }
      // Exactly one route for the page, and its element is guarded by that same page's access
      // (the admin route through adminOnly, which is defined with PAGES.admin.access).
      // element={<Page />} (unguarded) or element={wrapper(firstArg, ...)}.
      const routes = [
        ...APP.matchAll(
          /<Route\s+path=\{routePath\(PAGES\.(\w+)\)\}\s+element=\{\s*(?:<(\w+)|(\w+)\(\s*([^,)]*))/g,
        ),
      ];
      const own = routes.filter((m) => m[1] === key);
      expect(own, `${key}: one route`).toHaveLength(1);
      const [, , unguarded, wrapper, firstArg] = own[0];
      if (page.access === "public") {
        expect(unguarded, `${key} renders its page directly`).toBeDefined();
      } else if (key === "admin") {
        expect(wrapper).toBe("adminOnly");
        expect(APP).toContain("const adminOnly = (page) => guard(PAGES.admin.access, page);");
      } else {
        expect([wrapper, firstArg], `${key} guard`).toEqual(["guard", `PAGES.${key}.access`]);
      }
    }
    // Every page in PAGES is linked from somewhere (nothing defined for a page not built yet).
    expect([...linked].map(keyOf).sort()).toEqual(Object.keys(PAGES).sort());
  });

  it("paths and labels are unique; route paths are the page paths without the leading slash", () => {
    const pages = Object.values(PAGES);
    expect(new Set(pages.map((p) => p.path)).size).toBe(pages.length);
    expect(new Set(pages.map((p) => p.label)).size).toBe(pages.length);
    expect(routePath(PAGES.myEvents)).toBe("organizer/events");
    expect(routePath(PAGES.profile)).toBe("profile");
  });
});

describe("who may open what (the route guards; the API checks every request regardless)", () => {
  /** Mirrors the API's roles: user routes for user and gate, the gate pages for gate only, ... */
  const ALLOWED = {
    shows: AUDIENCES,
    login: AUDIENCES,
    register: AUDIENCES,
    tickets: ["user", "gate"],
    apply: ["user", "gate", "organizer"],
    gates: ["gate"],
    dashboard: ["organizer"],
    myEvents: ["organizer"],
    analytics: ["organizer"],
    admin: ["admin"],
    profile: ["user", "gate", "organizer", "admin"],
  };

  it("matches this table for every page and audience", () => {
    expect(Object.keys(ALLOWED).sort()).toEqual(Object.keys(PAGES).sort());
    for (const [key, allowed] of Object.entries(ALLOWED)) {
      for (const who of AUDIENCES) {
        expect(canOpen(PAGES[key], ME[who]), `${who} -> ${key}`).toBe(allowed.includes(who));
      }
    }
    expect(PAGES.profile.access).toEqual(SIGNED_IN);
  });

  it("gate access needs a `user` account with at least one gate (missing or zero means none)", () => {
    expect(audienceOf({ role: "user" })).toBe("user");
    expect(audienceOf({ role: "user", gate: { events: 0 } })).toBe("user");
    expect(audienceOf({ role: "user", gate: { events: 1 } })).toBe("gate");
    // Organizers and admins never get gate pages, whatever the count says.
    for (const role of ["organizer", "admin"]) {
      const me = { role, gate: { events: 3 } };
      expect(audienceOf(me)).toBe(role);
      expect(canOpen(PAGES.gates, me)).toBe(false);
    }
  });

  it("an account with a pre-U1 role (not migrated yet) sees only Shows and Profile", () => {
    for (const role of ["buyer", "staff"]) {
      const nav = navFor({ name: "L", role, gate: { events: 1 } });
      expect([labels(nav.main), labels(nav.account)]).toEqual([["Shows"], ["Profile"]]);
      for (const key of ["tickets", "apply", "gates", "dashboard", "admin"]) {
        expect(canOpen(PAGES[key], { role, gate: { events: 1 } }), `${role} -> ${key}`).toBe(false);
      }
    }
  });
});

describe("isActive: the current page (aria-current)", () => {
  const cases = [
    ["/", "shows"],
    ["/events/abc", null],
    ["/orders/abc", null],
    ["/tickets", "tickets"],
    ["/apply", "apply"],
    ["/staff", "gates"],
    ["/staff/events/abc/scan", "gates"],
    ["/organizer", "dashboard"],
    ["/organizer/events", "myEvents"],
    ["/organizer/events/new", "myEvents"],
    ["/organizer/events/abc", "myEvents"],
    ["/organizer/events/abc/analytics", "analytics"],
    ["/organizer/analytics", "analytics"],
    ["/admin", "admin"],
    ["/admin/orders/abc", "admin"],
    ["/profile", "profile"],
    ["/login", "login"],
    ["/register", "register"],
    ["/organizers", null], // a prefix of the text is not a parent page
    ["/administrator", null],
  ];
  it.each(cases)("%s -> %s", (pathname, expected) => {
    const active = Object.keys(PAGES).filter((k) => isActive(PAGES[k], pathname));
    expect(active).toEqual(expected ? [expected] : []);
  });
});

// Found in the browser check (2026-12-10): tapping the link for the page already open left the
// mobile menu open, because only a pathname change closed it.
describe("closeOnLinkClick: a link click inside a menu closes it", () => {
  /** A stand-in for a clicked element: `closest("a")` finds an enclosing link or not. */
  const clicked = (inLink) => ({
    target: { closest: (sel) => (sel === "a" && inLink ? {} : null) },
  });
  const run = (event) => {
    const calls = [];
    closeOnLinkClick((open) => calls.push(open))(event);
    return calls;
  };

  it("closes on a click on (or inside) a link", () => {
    expect(run(clicked(true))).toEqual([false]);
  });
  it("stays open for a click elsewhere in the menu (the account name, a gap)", () => {
    expect(run(clicked(false))).toEqual([]);
  });
  it("ignores a target that is not an element", () => {
    expect(run({ target: null })).toEqual([]);
    expect(run({ target: {} })).toEqual([]);
  });

  const LAYOUT = readFileSync(
    fileURLToPath(new URL("../src/components/Layout.jsx", import.meta.url)),
    "utf8",
  );
  it.each([
    ["mobile-menu", "setMenuOpen"],
    ["profile-menu", "setOpen"],
  ])("the navbar's #%s closes through it", (id, setter) => {
    const tag = LAYOUT.match(new RegExp(`<div\\s+id="${id}"[^>]*>`));
    expect(tag?.[0]).toContain(`onClick={closeOnLinkClick(${setter})}`);
  });
});
