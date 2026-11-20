import { Link } from "react-router-dom";
import { useSeats } from "../../../api/hooks.js";
import { useEventStaff, usePublishEvent } from "../../../api/organizer.js";
import { ConfirmButton, ErrorBox, Skeleton, Stamp, StepCard } from "../../../components/ui.jsx";
import { IconArrowRight, IconCheck } from "../../../components/icons.jsx";
import { eventToForm, validateDetails } from "../../../lib/forms.js";

export function PublishStep({ event, sections, onGo }) {
  const seatsQ = useSeats(event._id);
  const staffQ = useEventStaff(event._id);
  const publish = usePublishEvent(event._id);

  if (event.status !== "draft") {
    return (
      <StepCard title="On sale" intro="Buyers can find this event and pick seats now.">
        <Stamp className="mt-2 mb-8">ON SALE</Stamp>
        <Link to={`/events/${event._id}`} className="btn btn-primary">
          Open the public page <IconArrowRight size={18} />
        </Link>
      </StepCard>
    );
  }
  if (seatsQ.isPending || staffQ.isPending) return <Skeleton className="h-80" />;

  const seats = seatsQ.data?.seats ?? [];
  const seated = new Set(seats.map((s) => s.sectionId));
  const emptyTiers = sections.filter((s) => !seated.has(s._id));
  const staffCount = staffQ.data?.staff.length ?? 0;
  // Mirrors the server's publish rules, so the organizer sees what is missing before pressing.
  const checks = [
    {
      ok: Object.keys(validateDetails(eventToForm(event))).length === 0,
      label: "Details and dates are valid",
      step: "details",
    },
    { ok: sections.length > 0, label: "At least one price tier", step: "tiers" },
    {
      ok: seats.length > 0 && emptyTiers.length === 0,
      label:
        emptyTiers.length && sections.length
          ? `Every tier has seats (missing: ${emptyTiers.map((t) => t.name).join(", ")})`
          : `Every tier has seats on the map (${seats.length.toLocaleString("en-IN")} seats)`,
      step: "map",
    },
    {
      ok: staffCount > 0,
      label: staffCount ? `${staffCount} door staff assigned` : "Door staff assigned",
      step: "staff",
      optional: true,
    },
  ];
  const ready = checks.every((c) => c.ok || c.optional);

  return (
    <StepCard
      title="Publish"
      intro="Publishing opens sales. Price tiers and the seat map then lock, because orders will depend on them. You can still edit the details."
    >
      <ul className="space-y-2">
        {checks.map((c) => (
          <li
            key={c.label}
            className="flex items-center gap-3 rounded-xl border-2 border-ink bg-paper px-4 py-3"
          >
            <span
              className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-ink font-mono font-bold ${
                c.ok ? "bg-sage" : c.optional ? "bg-mustard-light" : "bg-paper-light"
              }`}
              aria-hidden="true"
            >
              {c.ok ? <IconCheck size={16} /> : c.optional ? "!" : "–"}
            </span>
            <span className="min-w-0 flex-1">
              <span className="sr-only">
                {c.ok ? "Done: " : c.optional ? "Recommended: " : "To do: "}
              </span>
              {c.label}
              {c.optional && !c.ok && <span className="label-caps ml-2">recommended</span>}
            </span>
            {!c.ok && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onGo(c.step)}>
                Fix
              </button>
            )}
          </li>
        ))}
      </ul>
      {publish.error && <ErrorBox error={publish.error} />}
      <ConfirmButton
        className="btn btn-primary"
        disabled={!ready}
        busy={publish.isPending}
        confirmLabel="Yes, open sales"
        onConfirm={() => publish.mutate()}
      >
        Publish event
      </ConfirmButton>
    </StepCard>
  );
}
