import { Link } from "react-router-dom";
import { useOrganizerSummary } from "../../api/organizer.js";
import { Empty, ErrorBox, Skeleton, StatusBadge } from "../../components/ui.jsx";
import { IconArrowRight, IconPlus } from "../../components/icons.jsx";
import { formatCents } from "../../lib/money.js";
import { dateParts } from "../../lib/dates.js";

function Stat({ label, value, note }) {
  return (
    <div className="card p-4">
      <p className="label-caps">{label}</p>
      <p className="mt-1 font-mono text-3xl font-bold">{value}</p>
      {note && <p className="mt-1 text-xs text-ink-muted">{note}</p>}
    </div>
  );
}

function Upcoming({ events }) {
  return (
    <ul className="space-y-3">
      {events.map((e) => {
        const d = dateParts(e.startsAt);
        return (
          <li key={e._id} className="card flex items-stretch overflow-hidden">
            <div className="grid w-20 shrink-0 place-items-center border-r-2 border-dashed border-ink bg-mustard py-3 text-center font-mono">
              <span>
                <span className="block text-2xl leading-none font-bold">{d.day}</span>
                <span className="text-xs font-semibold">{d.month}</span>
              </span>
            </div>
            <div className="min-w-0 flex-1 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg leading-tight font-bold">{e.title}</h3>
                <StatusBadge status={e.status} />
              </div>
              <p className="mt-1 text-sm text-ink-soft">
                {e.venue} · {d.weekday} {d.time}
              </p>
              <p className="mt-1 font-mono text-xs text-ink-muted">
                {e.ticketsSold.toLocaleString("en-IN")} ticket{e.ticketsSold === 1 ? "" : "s"} sold
                · {formatCents(e.revenueCents)}
              </p>
              <div className="mt-2 flex flex-wrap gap-4 text-sm font-bold">
                <Link to={`/organizer/events/${e._id}`} className="underline">
                  {e.status === "draft" ? "Continue setup" : "Edit"}
                </Link>
                {e.status !== "draft" && (
                  <Link to={`/organizer/events/${e._id}/analytics`} className="underline">
                    Sales & analytics
                  </Link>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Upgrade U2 (D9): a summary of the organizer's own events. */
export function Dashboard() {
  const { data, isPending, error } = useOrganizerSummary();
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Organizer</p>
          <h1 className="headline mt-2 text-6xl sm:text-7xl">Dashboard</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/organizer/events" className="btn btn-secondary">
            My events
          </Link>
          <Link to="/organizer/events/new" className="btn btn-primary">
            <IconPlus size={18} /> New event
          </Link>
        </div>
      </div>

      <div className="mt-8">
        {error && <ErrorBox error={error} />}
        {isPending && <Skeleton className="h-64" />}
        {data && data.totalEvents === 0 && (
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
        {data && data.totalEvents > 0 && (
          <>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Stat
                label="Paid revenue"
                value={formatCents(data.sales.revenueCents)}
                note={`${data.sales.orders.toLocaleString("en-IN")} paid orders`}
              />
              <Stat label="Tickets sold" value={data.sales.ticketsSold.toLocaleString("en-IN")} />
              <Stat
                label="Published"
                value={data.eventsByStatus.published}
                note={`of ${data.totalEvents} event${data.totalEvents === 1 ? "" : "s"}`}
              />
              <Stat
                label="Drafts"
                value={data.eventsByStatus.draft}
                note={
                  data.eventsByStatus.cancelled ? `${data.eventsByStatus.cancelled} cancelled` : ""
                }
              />
            </div>
            <p className="mt-3 max-w-2xl text-sm text-ink-soft">
              Across all your events. Money counts only payments that were captured and kept:
              refunded orders are left out.
            </p>

            <section className="mt-10">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <h2 className="text-2xl font-bold">Coming up</h2>
                <Link to="/organizer/events" className="flex items-center gap-1 text-sm font-bold">
                  All your events <IconArrowRight size={16} />
                </Link>
              </div>
              <div className="mt-4">
                {data.upcoming.length ? (
                  <Upcoming events={data.upcoming} />
                ) : (
                  <Empty title="Nothing coming up">
                    None of your events is still to come. Past and cancelled events are under My
                    events.
                  </Empty>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
