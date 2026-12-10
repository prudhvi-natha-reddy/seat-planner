// Upgrade U2: the pure parts of the Profile page (D8) and the organizer Analytics picker (D9).
import { describe, it, expect } from "vitest";
import { applicationSummary, roleDescription } from "../src/lib/profile.js";
import { analyticsChoices } from "../src/lib/organizer.js";

describe("Profile: organizer application line (D8)", () => {
  const app = (status, extra = {}) => ({ organization: "Pune Jazz", status, ...extra });

  it("user accounts: each status, and the way to apply only where an application can be sent", () => {
    expect(applicationSummary(null, "user")).toEqual({
      text: "You have not applied to organize events.",
      canApply: true,
    });
    expect(applicationSummary(app("PENDING"), "user")).toEqual({
      text: "Pune Jazz: waiting for an admin to review it.",
      canApply: false,
    });
    expect(applicationSummary(app("REJECTED", { decisionReason: "No venue yet" }), "user")).toEqual(
      {
        text: 'Pune Jazz: not approved ("No venue yet").',
        canApply: true,
      },
    );
    expect(applicationSummary(app("REJECTED"), "user").text).toBe("Pune Jazz: not approved.");
    // Approved but the session still says `user` (until its next refresh): nothing to apply for.
    expect(applicationSummary(app("APPROVED"), "user")).toEqual({
      text: "Pune Jazz: approved.",
      canApply: false,
    });
  });

  it("organizers never get a way to apply; admins get no application line at all", () => {
    expect(applicationSummary(app("APPROVED"), "organizer")).toEqual({
      text: "Pune Jazz: approved.",
      canApply: false,
    });
    expect(applicationSummary(null, "organizer")).toEqual({
      text: "Organizer account. There is no application on file.",
      canApply: false,
    });
    expect(applicationSummary(app("REJECTED"), "organizer").canApply).toBe(false);
    expect(applicationSummary(null, "admin")).toBeNull();
    expect(applicationSummary(app("APPROVED"), "admin")).toBeNull();
  });

  it("describes each role, and says what to do about a pre-U1 role", () => {
    for (const role of ["user", "organizer", "admin"]) {
      expect(roleDescription(role).length, role).toBeGreaterThan(20);
    }
    expect(roleDescription("user")).toMatch(/staff list/);
    expect(roleDescription("buyer")).toMatch(/before the role update/);
  });
});

describe("Analytics picker (D9)", () => {
  it("offers every event except drafts, keeping My events' order", () => {
    const events = [
      { _id: "1", status: "published" },
      { _id: "2", status: "draft" },
      { _id: "3", status: "cancelled" },
      { _id: "4", status: "published" },
    ];
    expect(analyticsChoices(events).map((e) => e._id)).toEqual(["1", "3", "4"]);
    expect(analyticsChoices([])).toEqual([]);
  });
});
