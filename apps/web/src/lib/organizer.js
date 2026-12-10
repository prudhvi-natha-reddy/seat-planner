/** Upgrade U2 (D9): pure helpers for the organizer pages (unit-tested). */

/**
 * The events the Analytics picker offers: everything except drafts (a draft has never been on
 * sale, so it has nothing to show), in the order given (My events' order: newest first).
 */
export const analyticsChoices = (events) => events.filter((e) => e.status !== "draft");
