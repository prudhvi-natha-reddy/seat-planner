import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useEvent } from "../../api/hooks.js";
import { ErrorBox, Skeleton, StatusBadge } from "../../components/ui.jsx";
import { IconArrowLeft, IconArrowRight } from "../../components/icons.jsx";
import { DetailsStep } from "./steps/DetailsStep.jsx";
import { TiersStep } from "./steps/TiersStep.jsx";
import { SeatMapStep } from "./steps/SeatMapStep.jsx";
import { StaffStep } from "./steps/StaffStep.jsx";
import { PublishStep } from "./steps/PublishStep.jsx";

const STEPS = [
  { id: "details", label: "Details" },
  { id: "tiers", label: "Price tiers" },
  { id: "map", label: "Seat map" },
  { id: "staff", label: "Staff" },
  { id: "publish", label: "Publish" },
];

/**
 * Create/edit an event in five steps. The current step lives in the URL (?step=map), so the back
 * button, refresh and shared links all land on the same step.
 */
export function EventEditor() {
  const { id } = useParams();
  const isNew = !id;
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get("step");
  const step = !isNew && STEPS.some((s) => s.id === requested) ? requested : "details";
  const eventQ = useEvent(id);
  const go = (next) => setParams({ step: next });

  if (!isNew && eventQ.error) return <ErrorBox error={eventQ.error} />;
  if (!isNew && eventQ.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-16 w-2/3" />
        <Skeleton className="h-12" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  const event = eventQ.data?.event ?? null;
  const sections = eventQ.data?.sections ?? [];
  const locked = !!event && event.status !== "draft";
  const index = STEPS.findIndex((s) => s.id === step);

  return (
    <div>
      <Link
        to="/organizer/events"
        className="label-caps inline-flex items-center gap-1.5 hover:text-ink"
      >
        <IconArrowLeft size={14} /> Your events
      </Link>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="headline min-w-0 text-5xl break-words sm:text-6xl">
          {event?.title ?? "New event"}
        </h1>
        {event && <StatusBadge status={event.status} />}
      </div>
      {event?.status === "published" && (
        <Link
          to={`/events/${event._id}`}
          className="mt-2 inline-flex items-center gap-1 text-sm font-bold underline"
        >
          View the public page <IconArrowRight size={16} />
        </Link>
      )}

      <nav
        aria-label="Event setup"
        className="no-scrollbar -mx-4 mt-6 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0"
      >
        <ol className="flex min-w-max gap-2">
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className="chip aria-[current=step]:bg-ink aria-[current=step]:text-paper disabled:cursor-not-allowed disabled:opacity-40"
                aria-current={s.id === step ? "step" : undefined}
                disabled={isNew && s.id !== "details"}
                onClick={() => go(s.id)}
              >
                <span className="grid h-6 w-6 place-items-center rounded-full border-2 border-current font-mono text-xs">
                  {i + 1}
                </span>
                {s.label}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <p className="sr-only" aria-live="polite">
        Step {index + 1} of {STEPS.length}: {STEPS[index].label}
      </p>

      <div className="mt-6">
        {step === "details" && (
          <DetailsStep
            event={event}
            onCreated={(created) =>
              nav(`/organizer/events/${created._id}?step=tiers`, { replace: true })
            }
            onNext={() => go("tiers")}
          />
        )}
        {step === "tiers" && (
          <TiersStep event={event} sections={sections} locked={locked} onNext={() => go("map")} />
        )}
        {step === "map" && (
          <SeatMapStep
            event={event}
            sections={sections}
            locked={locked}
            onNext={() => go("staff")}
          />
        )}
        {step === "staff" && <StaffStep event={event} onNext={() => go("publish")} />}
        {step === "publish" && <PublishStep event={event} sections={sections} onGo={go} />}
      </div>
    </div>
  );
}
