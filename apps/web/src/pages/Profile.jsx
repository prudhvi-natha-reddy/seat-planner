import { Link, useNavigate } from "react-router-dom";
import { useAuthMutation, useMe } from "../api/hooks.js";
import { useMyAssignments } from "../api/organizer.js";
import { useMyApplication } from "../api/admin.js";
import { ErrorBox, Skeleton, StatusBadge } from "../components/ui.jsx";
import { dateParts } from "../lib/dates.js";
import { applicationSummary, roleDescription } from "../lib/profile.js";

function Section({ title, children }) {
  return (
    <section className="card p-5">
      <h2 className="text-xl font-bold">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** The events this `user` account can scan tickets for (organizers add them by email). */
function GateAccess() {
  const { data, isPending, error } = useMyAssignments();
  if (isPending) return <Skeleton className="h-20" />;
  if (error) return <ErrorBox error={error} />;
  if (!data.events.length) {
    return (
      <p className="text-sm text-ink-soft">
        You are not on any event&apos;s staff list. An organizer can add you to their event by your
        email address.
      </p>
    );
  }
  return (
    <ul className="divide-y-2 divide-ink/10">
      {data.events.map((e) => {
        const d = dateParts(e.startsAt);
        return (
          <li key={e._id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0">
              <span className="font-semibold">{e.title}</span>
              <span className="block text-sm text-ink-soft">
                {e.venue} · {d.day} {d.month} · {d.time}
              </span>
            </span>
            <span className="flex items-center gap-3">
              <StatusBadge status={e.status} />
              {e.status === "published" && (
                <Link to={`/staff/events/${e._id}/scan`} className="text-sm font-bold underline">
                  Open scanner
                </Link>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Application({ role }) {
  const { data, isPending, error } = useMyApplication();
  if (isPending) return <Skeleton className="h-12" />;
  if (error) return <ErrorBox error={error} />;
  const summary = applicationSummary(data.application, role);
  return (
    <p className="text-sm">
      {summary.text}{" "}
      {summary.canApply && (
        <Link to="/apply" className="font-bold underline">
          Apply to organize
        </Link>
      )}
    </p>
  );
}

/** Upgrade U2 (D8): read-only account details, gate access, organizer application, log out. */
export function Profile() {
  const { data: me } = useMe(); // the route guard only renders this for a signed-in account
  const logout = useAuthMutation("/auth/logout");
  const nav = useNavigate();
  const showsApplication = applicationSummary(null, me.role) !== null;

  return (
    <div className="mx-auto max-w-2xl">
      <p className="label-caps">Your account</p>
      <h1 className="headline mt-2 text-6xl">Profile</h1>

      <div className="mt-8 space-y-6">
        <Section title="Details">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="font-semibold text-ink-muted">Name</dt>
            <dd className="min-w-0 break-words">{me.name}</dd>
            <dt className="font-semibold text-ink-muted">Email</dt>
            <dd className="min-w-0 break-words">{me.email}</dd>
            <dt className="font-semibold text-ink-muted">Role</dt>
            <dd>
              <span className="label-caps rounded border border-ink/30 px-1.5 py-0.5">
                {me.role}
              </span>
              <span className="mt-1 block text-ink-soft">{roleDescription(me.role)}</span>
            </dd>
          </dl>
        </Section>

        {me.role === "user" && (
          <Section title="Gate access">
            <GateAccess />
          </Section>
        )}

        {showsApplication && (
          <Section title="Organizer application">
            <Application role={me.role} />
          </Section>
        )}

        <div>
          <button
            className="btn btn-secondary"
            onClick={() => logout.mutate(undefined, { onSuccess: () => nav("/") })}
            disabled={logout.isPending}
          >
            {logout.isPending ? "Logging out…" : "Log out"}
          </button>
          {logout.error && (
            <div className="mt-3">
              <ErrorBox error={logout.error} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
