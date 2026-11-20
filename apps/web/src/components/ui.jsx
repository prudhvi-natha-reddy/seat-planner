import { useState } from "react";
import { SECTION_COLORS } from "@ticketing/shared";
import { IconCheck, IconMinus, IconPlus, IconTicket } from "./icons.jsx";

export const Skeleton = ({ className = "" }) => (
  <div className={`skeleton ${className}`} aria-hidden="true" />
);

const TONES = {
  error: "border-l-tomato",
  warning: "border-l-mustard",
  info: "border-l-sage",
};

/** Inline message card. Errors interrupt screen readers (alert); others are polite (status). */
export function Notice({ tone = "error", title, children, className = "" }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`rounded-xl border-2 border-l-[10px] border-ink bg-paper-light px-4 py-3 text-sm ${TONES[tone]} animate-rise ${className}`}
    >
      {title && <p className="font-bold">{title}</p>}
      <div className="text-ink-soft">{children}</div>
    </div>
  );
}

export const ErrorBox = ({ error, children }) => (
  <Notice tone="error">{children ?? error?.message ?? "Something went wrong"}</Notice>
);

export function Empty({ title, children, action }) {
  return (
    <div className="rounded-2xl border-2 border-dashed border-ink/40 px-6 py-14 text-center">
      <IconTicket size={44} className="mx-auto -rotate-12 text-tomato" />
      <h2 className="headline mt-4 text-4xl">{title}</h2>
      {children && <p className="mx-auto mt-2 max-w-sm text-ink-soft">{children}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

/**
 * A ticket's tear line: a dashed rule with half-moon notches cut into both edges of the card.
 * Must sit directly inside a `.card` with no horizontal padding (children carry their own padding).
 */
export function Perforation({ className = "" }) {
  return (
    <div className={`relative ${className}`} aria-hidden="true">
      <div className="border-t-2 border-dashed border-ink/35" />
      <span className="notch -top-[11px] -left-[13px] [clip-path:inset(0_0_0_50%)]" />
      <span className="notch -top-[11px] -right-[13px] [clip-path:inset(0_50%_0_0)]" />
    </div>
  );
}

/** A rubber stamp ("EXPIRED", "RELEASED"). Decorative: the page heading states the status. */
export function Stamp({ children, className = "" }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none w-fit rotate-[-10deg] rounded-lg border-4 border-double border-tomato px-3 py-1 font-mono text-2xl font-extrabold tracking-[0.2em] text-tomato opacity-85 animate-pop sm:text-3xl ${className}`}
    >
      {children}
    </div>
  );
}

/** Label + control + hint or error. The error is linked to the control via aria-describedby. */
export function Field({ id, label, hint, error, children }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-bold">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-sm font-semibold text-tomato-dark">
          {error}
        </p>
      ) : (
        hint && <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>
      )}
    </div>
  );
}

/** Props for an input whose Field may show an error. */
export const invalidProps = (id, error) =>
  error ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {};

/** Big, finger-friendly number input with − and + buttons. Always holds a whole number in range. */
export function NumberStepper({ id, value, onChange, min, max, label }) {
  const clampTo = (n) => Math.min(max, Math.max(min, n));
  return (
    <div className="flex items-stretch overflow-hidden rounded-[10px] border-2 border-ink bg-paper-light transition-shadow focus-within:shadow-[0_0_0_4px_var(--color-mustard)]">
      <button
        type="button"
        className="grid w-11 shrink-0 place-items-center border-r-2 border-ink hover:bg-mustard-light disabled:opacity-35"
        aria-label={`Fewer ${label}`}
        disabled={value <= min}
        onClick={() => onChange(clampTo(value - 1))}
      >
        <IconMinus size={18} />
      </button>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        onChange={(e) => {
          const n = Number.parseInt(e.target.value, 10);
          onChange(Number.isNaN(n) ? min : clampTo(n));
        }}
        className="h-12 w-full min-w-0 [appearance:textfield] bg-transparent text-center font-mono text-lg font-bold outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button
        type="button"
        className="grid w-11 shrink-0 place-items-center border-l-2 border-ink hover:bg-mustard-light disabled:opacity-35"
        aria-label={`More ${label}`}
        disabled={value >= max}
        onClick={() => onChange(clampTo(value + 1))}
      >
        <IconPlus size={18} />
      </button>
    </div>
  );
}

const BADGES = {
  draft: ["Draft", "border-dashed bg-paper-light text-ink"],
  published: ["On sale", "bg-moss text-paper-light"],
  cancelled: ["Cancelled", "bg-tomato text-ink"],
};
export function StatusBadge({ status }) {
  const [label, tone] = BADGES[status] ?? [status, "bg-paper-light"];
  return (
    <span
      className={`inline-flex items-center rounded-full border-2 border-ink px-2.5 py-0.5 font-mono text-[0.7rem] font-bold tracking-[0.14em] uppercase ${tone}`}
    >
      {label}
    </span>
  );
}

/** Two-step button for destructive or irreversible actions: press, then confirm (or cancel). */
export function ConfirmButton({
  children,
  confirmLabel = "Yes, do it",
  onConfirm,
  disabled,
  busy,
  className = "btn btn-secondary btn-sm",
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button
        type="button"
        className={className}
        disabled={disabled || busy}
        onClick={() => setAsking(true)}
      >
        {busy ? "Working…" : children}
      </button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2" role="group" aria-label="Confirm">
      <button
        type="button"
        autoFocus
        className="btn btn-primary btn-sm"
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}

/** Tier colour picker: native radio buttons (arrow keys work), drawn as swatches. */
export function ColorSwatches({ name, value, onChange, disabled }) {
  const options = SECTION_COLORS.some((c) => c.hex === value)
    ? SECTION_COLORS
    : [...SECTION_COLORS, { name: "Current colour", hex: value }];
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1.5 text-sm font-bold">Colour</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((c) => (
          <label key={c.hex} className="cursor-pointer">
            <input
              type="radio"
              name={name}
              value={c.hex}
              checked={value === c.hex}
              onChange={() => onChange(c.hex)}
              className="peer sr-only"
            />
            <span
              className="grid h-10 w-10 place-items-center rounded-full border-2 border-ink transition-transform peer-checked:scale-110 peer-checked:shadow-print-sm peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink hover:scale-110"
              style={{ background: c.hex }}
            >
              {value === c.hex && <IconCheck size={18} className="text-ink" />}
            </span>
            <span className="sr-only">{c.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Container for one step of the organizer's event editor. */
export function StepCard({ title, intro, children }) {
  return (
    <section className="card p-5 shadow-print sm:p-8">
      <h2 className="headline text-4xl sm:text-5xl">{title}</h2>
      {intro && <p className="mt-2 max-w-2xl text-ink-soft">{intro}</p>}
      <div className="mt-6 space-y-5">{children}</div>
    </section>
  );
}
