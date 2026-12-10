/**
 * Upgrade U2 (audit L4): when the signed-in account changes (log in, sign up, log out), nothing
 * cached for the previous account may be shown to the next one on the same browser: tickets,
 * profile, organizer and admin data. Every cached query except `/me` is dropped (pages fetch again
 * when they need it); `/me` is replaced in place, so components already reading it update at once.
 *
 * @param {import("@tanstack/react-query").QueryClient} qc
 * @param {readonly unknown[]} meKey the `/me` query key
 * @param {object | null} user the new account, or null after logging out
 */
export function resetForAccount(qc, meKey, user) {
  const notMe = (query) => query.queryKey[0] !== meKey[0];
  qc.cancelQueries({ predicate: notMe });
  qc.removeQueries({ predicate: notMe });
  qc.setQueryData(meKey, user ?? null);
}
