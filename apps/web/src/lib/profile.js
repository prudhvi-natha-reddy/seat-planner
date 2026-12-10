/** Upgrade U2 (D8): what the read-only Profile page says (pure, unit-tested). */

const ROLE_DESCRIPTIONS = {
  user: "Buy tickets, apply to organize events, and scan tickets at any event whose organizer adds you to its staff list.",
  organizer: "Create events, design seat maps, add gate staff and see your sales.",
  admin: "Support desk: accounts, organizer applications, events, orders and the audit log.",
};

/** One sentence on what this role can do. */
export const roleDescription = (role) =>
  ROLE_DESCRIPTIONS[role] ??
  "This account still has a role from before the role update. An admin can set its role.";

/**
 * The organizer-application line for a profile, or null where it does not apply (admins).
 * `canApply`: show the way to /apply (only `user` accounts can send an application).
 * @returns {{ text: string, canApply: boolean } | null}
 */
export function applicationSummary(application, role) {
  if (role !== "user" && role !== "organizer") return null;
  const canApply = role === "user";
  if (!application) {
    return role === "organizer"
      ? { text: "Organizer account. There is no application on file.", canApply: false }
      : { text: "You have not applied to organize events.", canApply };
  }
  const org = application.organization;
  switch (application.status) {
    case "PENDING":
      return { text: `${org}: waiting for an admin to review it.`, canApply: false };
    case "APPROVED":
      return { text: `${org}: approved.`, canApply: false };
    case "REJECTED":
      return {
        text: `${org}: not approved${application.decisionReason ? ` ("${application.decisionReason}")` : ""}.`,
        canApply,
      };
    default:
      return { text: `${org}: ${String(application.status).toLowerCase()}.`, canApply: false };
  }
}
