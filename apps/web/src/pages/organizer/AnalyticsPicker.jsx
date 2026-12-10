import { Link } from "react-router-dom";
import { useMyEvents } from "../../api/organizer.js";
import { Empty, ErrorBox, Skeleton, StatusBadge } from "../../components/ui.jsx";
import { IconArrowRight } from "../../components/icons.jsx";
import { dateParts } from "../../lib/dates.js";
import { analyticsChoices } from "../../lib/organizer.js";

/** Upgrade U2 (D9): pick an event, then open its existing per-event analytics page. */
export function AnalyticsPicker() {
  const { data, isPending, error } = useMyEvents();
  const choices = data ? analyticsChoices(data.items) : [];
  return (
    <div>
      <p className="label-caps">Organizer</p>
      <h1 className="headline mt-2 text-6xl sm:text-7xl">Analytics</h1>
      <p className="mt-3 max-w-xl text-ink-soft">
        Pick an event to see its sales by day, occupancy and revenue per price tier.
      </p>
      <div className="mt-8">
        {error && <ErrorBox error={error} />}
        {isPending && <Skeleton className="h-40" />}
        {data && choices.length === 0 && (
          <Empty
            title="Nothing to show yet"
            action={
              <Link to="/organizer/events" className="btn btn-primary">
                Go to my events
              </Link>
            }
          >
            Analytics start when an event is published.
          </Empty>
        )}
        {choices.length > 0 && (
          <ul className="divide-y-2 divide-ink/10 rounded-xl border-2 border-ink bg-paper-light">
            {choices.map((e) => {
              const d = dateParts(e.startsAt);
              return (
                <li key={e._id}>
                  <Link
                    to={`/organizer/events/${e._id}/analytics`}
                    className="group flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-mustard-light"
                  >
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-bold">{e.title}</span>
                        <StatusBadge status={e.status} />
                      </span>
                      <span className="block text-sm text-ink-soft">
                        {e.venue} · {d.day} {d.month} · {d.time}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 text-sm font-bold">
                      Sales & analytics
                      <IconArrowRight
                        size={16}
                        className="transition-transform group-hover:translate-x-1"
                      />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {data && data.total > data.items.length && (
          <p className="mt-3 text-sm text-ink-muted">
            Showing your {data.items.length} newest events.
          </p>
        )}
      </div>
    </div>
  );
}
