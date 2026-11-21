import { useId, useState } from "react";
import { MAX_REASON_LENGTH } from "@ticketing/shared";
import { reasonError } from "../lib/admin.js";
import { ErrorBox } from "./ui.jsx";

/**
 * An admin action that needs a written reason (it is stored in the audit log). The button opens a
 * small form; nothing happens until the reason is written and the action confirmed.
 * @param {{ label: string, confirmLabel?: string, onSubmit: (reason: string) => Promise<unknown>,
 *           warning?: string, tone?: "primary" | "secondary" }} props
 */
export function ReasonAction({
  label,
  confirmLabel,
  onSubmit,
  warning,
  tone = "secondary",
  disabled,
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const problem = reasonError(reason);

  if (!open) {
    return (
      <button
        type="button"
        className={`btn btn-${tone} btn-sm`}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
    );
  }
  return (
    <form
      className="w-full space-y-2 rounded-xl border-2 border-ink bg-paper-light p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setTried(true);
        if (problem) return;
        setBusy(true);
        setError(null);
        try {
          await onSubmit(reason.trim());
          setOpen(false);
          setReason("");
          setTried(false);
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      {warning && <p className="text-sm font-semibold">{warning}</p>}
      <label htmlFor={id} className="block text-sm font-bold">
        Reason (kept in the audit log)
      </label>
      <textarea
        id={id}
        className="input min-h-20"
        value={reason}
        maxLength={MAX_REASON_LENGTH}
        autoFocus
        onChange={(e) => setReason(e.target.value)}
        aria-invalid={tried && !!problem}
      />
      {tried && problem && <p className="text-sm font-semibold text-tomato-dark">{problem}</p>}
      {error && <ErrorBox error={error} />}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary btn-sm" disabled={busy}>
          {busy ? "Working…" : (confirmLabel ?? label)}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setOpen(false)}
          disabled={busy}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
