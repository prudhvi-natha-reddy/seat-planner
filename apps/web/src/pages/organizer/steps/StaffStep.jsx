import { useState } from "react";
import { useAssignStaff, useEventStaff, useUnassignStaff } from "../../../api/organizer.js";
import {
  ConfirmButton,
  ErrorBox,
  Field,
  Notice,
  Skeleton,
  StepCard,
} from "../../../components/ui.jsx";
import { IconArrowRight, IconPlus } from "../../../components/icons.jsx";

export function StaffStep({ event, onNext }) {
  const staffQ = useEventStaff(event._id);
  const assign = useAssignStaff(event._id);
  const unassign = useUnassignStaff(event._id);
  const [email, setEmail] = useState("");
  const staff = staffQ.data?.staff ?? [];

  const submit = (e) => {
    e.preventDefault();
    if (!email.trim()) return;
    assign.mutate(email.trim(), { onSuccess: () => setEmail("") });
  };

  return (
    <StepCard
      title="Door staff"
      intro="Staff scan tickets at the entrance. They can only scan events you add them to."
    >
      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <Field
            id="staff-email"
            label="Staff member's email"
            hint={
              // MODE, not DEV: DEV follows NODE_ENV, so `vite build` with NODE_ENV=test would keep the
              // demo address. MODE is "production" in every `vite build` and is replaced at build time,
              // so this text is dropped from the bundle (test/productionBuild.test.js).
              import.meta.env.MODE === "development"
                ? "Staff accounts are created by an admin. To try it, use the demo account staff@demo.test."
                : "Staff accounts are created by an admin."
            }
          >
            <input
              id="staff-email"
              type="email"
              inputMode="email"
              autoComplete="off"
              className="input"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                assign.reset();
              }}
            />
          </Field>
        </div>
        <button
          className="btn btn-primary sm:mb-[1.6rem]"
          disabled={assign.isPending || !email.trim()}
        >
          <IconPlus size={16} /> {assign.isPending ? "Adding…" : "Add"}
        </button>
      </form>
      {assign.error && <ErrorBox error={assign.error} />}
      {unassign.error && <ErrorBox error={unassign.error} />}

      {staffQ.isPending && <Skeleton className="h-24" />}
      {staffQ.error && <ErrorBox error={staffQ.error} />}
      {staffQ.data &&
        (staff.length === 0 ? (
          <Notice tone="warning" title="Nobody on the door yet">
            You can publish without staff, but nobody will be able to scan tickets.
          </Notice>
        ) : (
          <ul className="space-y-2">
            {staff.map((s) => (
              <li
                key={s.staffId}
                className="flex animate-rise flex-wrap items-center gap-3 rounded-xl border-2 border-ink bg-paper px-4 py-3"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full border-2 border-ink bg-mustard font-mono font-bold">
                  {s.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block font-semibold">{s.name}</span>
                  <span className="block truncate font-mono text-sm text-ink-soft">{s.email}</span>
                </span>
                <ConfirmButton onConfirm={() => unassign.mutate(s.staffId)} confirmLabel="Remove">
                  Remove
                </ConfirmButton>
              </li>
            ))}
          </ul>
        ))}

      <div>
        <button type="button" className="btn btn-secondary" onClick={onNext}>
          Next: publish <IconArrowRight size={18} />
        </button>
      </div>
    </StepCard>
  );
}
