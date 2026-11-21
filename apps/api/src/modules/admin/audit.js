import { AuditLog } from "./auditLog.model.js";

/**
 * Writes the audit record for an admin action. It takes the action's own session and refuses to run
 * without one, so the record is part of the same transaction as the change: if the action commits,
 * its record exists; if it aborts, neither does. "Every admin action appears in the audit log" then
 * holds by construction, not by remembering to log afterwards.
 *
 * @param {import("mongoose").ClientSession} session
 * @param {{ actorId: string, action: string, targetType: string, targetId: string,
 *           reason: string, details?: object, at?: Date }} entry
 */
export async function recordAudit(session, { at = new Date(), details = {}, ...entry }) {
  if (!session?.inTransaction?.()) {
    throw new Error("recordAudit must run inside the action's transaction");
  }
  const [row] = await AuditLog.create([{ ...entry, details, at }], { session });
  return row;
}
