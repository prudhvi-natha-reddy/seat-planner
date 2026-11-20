import { IconTicket } from "./icons.jsx";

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
