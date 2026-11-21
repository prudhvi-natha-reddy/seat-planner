import { Link } from "react-router-dom";
import { useMyEvents } from "../../api/organizer.js";
import { Empty, ErrorBox, Perforation, Skeleton, StatusBadge } from "../../components/ui.jsx";
import { PosterArt } from "../../components/PosterArt.jsx";
import { IconArrowRight, IconPlus } from "../../components/icons.jsx";
import { dateParts } from "../../lib/dates.js";

/** The step a draft most likely needs next, so "Continue setup" lands in the right place. */
function nextStep(event) {
  if (event.status !== "draft") return "details";
  if (event.tierCount === 0) return "tiers";
  if (event.seatCount === 0) return "map";
  return "publish";
}

function OrganizerEventCard({ event, index }) {
  const d = dateParts(event.startsAt);
  return (
    <li className="animate-rise" style={{ animationDelay: `${Math.min(index, 8) * 60}ms` }}>
      <Link
        to={`/organizer/events/${event._id}?step=${nextStep(event)}`}
        className="group card block shadow-print transition-[transform,box-shadow] duration-200 hover:-translate-y-1 hover:shadow-print-lg"
      >
        <div className="relative overflow-hidden rounded-t-[14px] border-b-2 border-ink">
          <PosterArt title={event.title} className="block aspect-[16/9] w-full" />
          <span className="absolute top-3 right-3">
            <StatusBadge status={event.status} />
          </span>
        </div>
        <div className="px-5 pt-4 pb-4">
          <h2 className="text-xl leading-tight font-bold">{event.title}</h2>
          <p className="mt-1 text-sm text-ink-soft">{event.venue}</p>
          <p className="mt-2 font-mono text-xs text-ink-muted">
            {event.tierCount} tier{event.tierCount === 1 ? "" : "s"} ·{" "}
            {event.seatCount.toLocaleString("en-IN")} seats
          </p>
        </div>
        <Perforation />
        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <span className="font-mono text-sm font-semibold">
            {d.day} {d.month} · {d.time}
          </span>
          <span className="flex items-center gap-1.5 text-sm font-bold">
            {event.status === "draft" ? "Continue setup" : "Edit"}
            <IconArrowRight size={18} className="transition-transform group-hover:translate-x-1" />
          </span>
        </div>
      </Link>
      {event.status !== "draft" && (
        <Link
          to={`/organizer/events/${event._id}/analytics`}
          className="mt-2 inline-flex items-center gap-1.5 px-1 text-sm font-bold underline"
        >
          Sales & analytics <IconArrowRight size={16} />
        </Link>
      )}
    </li>
  );
}

export function OrganizerHome() {
  const { data, isPending, error } = useMyEvents();
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Organizer</p>
          <h1 className="headline mt-2 text-6xl sm:text-7xl">Your events</h1>
        </div>
        <Link to="/organizer/events/new" className="btn btn-primary">
          <IconPlus size={18} /> New event
        </Link>
      </div>

      <div className="mt-8">
        {error && <ErrorBox error={error} />}
        {isPending && (
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" aria-label="Loading your events">
            {[0, 1, 2].map((i) => (
              <li key={i}>
                <Skeleton className="h-80" />
              </li>
            ))}
          </ul>
        )}
        {data && data.items.length === 0 && (
          <Empty
            title="No events yet"
            action={
              <Link to="/organizer/events/new" className="btn btn-primary">
                Create your first event
              </Link>
            }
          >
            Five short steps: details, price tiers, seat map, staff, publish.
          </Empty>
        )}
        {data && data.items.length > 0 && (
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {data.items.map((e, i) => (
              <OrganizerEventCard key={e._id} event={e} index={i} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
