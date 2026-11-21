import { useMemo, useState } from "react";
import { useSaveEvent } from "../../../api/organizer.js";
import { PURCHASE_LIMIT } from "@ticketing/shared";
import {
  ErrorBox,
  Field,
  Notice,
  NumberStepper,
  StepCard,
  invalidProps,
} from "../../../components/ui.jsx";
import { IconArrowRight } from "../../../components/icons.jsx";
import { eventToForm, fromLocalInput, validateDetails } from "../../../lib/forms.js";

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function DetailsStep({ event, onCreated, onNext }) {
  const initial = useMemo(() => eventToForm(event), [event]);
  const [form, setForm] = useState(initial);
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const save = useSaveEvent(event?._id);

  const errors = validateDetails(form);
  // Show a field's error once the user has left it or tried to save: not while they are typing.
  const errorFor = (k) => ((touched[k] || submitted) && errors[k]) || null;
  const dirty = Object.keys(form).some((k) => form[k] !== initial[k]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const blur = (k) => () => setTouched((t) => ({ ...t, [k]: true }));

  const submit = (e) => {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length) return;
    const body = {
      title: form.title.trim(),
      venue: form.venue.trim(),
      description: form.description.trim(),
      startsAt: fromLocalInput(form.startsAt),
      salesOpenAt: fromLocalInput(form.salesOpenAt),
      salesCloseAt: fromLocalInput(form.salesCloseAt),
      maxTicketsPerBuyer: form.maxTicketsPerBuyer,
    };
    save.mutate(body, {
      onSuccess: ({ event: saved }) => {
        setForm(eventToForm(saved)); // what the server stored (trimmed), so the form is clean again
        if (!event) onCreated(saved);
      },
    });
  };

  const input = (k, props = {}) => (
    <input
      id={`ev-${k}`}
      className="input"
      value={form[k]}
      onChange={set(k)}
      onBlur={blur(k)}
      {...invalidProps(`ev-${k}`, errorFor(k))}
      {...props}
    />
  );

  return (
    <StepCard
      title={event ? "Details" : "New event"}
      intro="The basics buyers see first. You can change these later, even after the event goes on sale."
    >
      <form onSubmit={submit} noValidate className="space-y-5">
        <Field id="ev-title" label="Show title" error={errorFor("title")}>
          {input("title", { maxLength: 120, placeholder: "e.g. Midnight Jazz at the Pier" })}
        </Field>
        <Field id="ev-venue" label="Venue" error={errorFor("venue")}>
          {input("venue", { maxLength: 160, placeholder: "e.g. Bandra Amphitheatre, Mumbai" })}
        </Field>
        <Field
          id="ev-description"
          label="Description"
          hint={`${form.description.length.toLocaleString("en-IN")} / 5,000 characters. Optional.`}
          error={errorFor("description")}
        >
          <textarea
            id="ev-description"
            className="input min-h-28"
            value={form.description}
            onChange={set("description")}
            onBlur={blur("description")}
            maxLength={5000}
            {...invalidProps("ev-description", errorFor("description"))}
          />
        </Field>
        <div className="grid gap-5 md:grid-cols-3">
          <Field id="ev-startsAt" label="Show starts" error={errorFor("startsAt")}>
            {input("startsAt", { type: "datetime-local" })}
          </Field>
          <Field id="ev-salesOpenAt" label="Sales open" error={errorFor("salesOpenAt")}>
            {input("salesOpenAt", { type: "datetime-local" })}
          </Field>
          <Field id="ev-salesCloseAt" label="Sales close" error={errorFor("salesCloseAt")}>
            {input("salesCloseAt", { type: "datetime-local" })}
          </Field>
        </div>
        <p className="label-caps">Times are in your time zone ({TIME_ZONE}).</p>
        <div className="max-w-xs">
          <Field
            id="ev-maxTickets"
            label="Tickets per buyer"
            hint="The most one person can buy for this show, across all their orders. Can be changed later."
            error={errorFor("maxTicketsPerBuyer")}
          >
            <NumberStepper
              id="ev-maxTickets"
              label="tickets per buyer"
              value={form.maxTicketsPerBuyer}
              min={PURCHASE_LIMIT.MIN}
              max={PURCHASE_LIMIT.MAX}
              onChange={(v) => setForm((f) => ({ ...f, maxTicketsPerBuyer: v }))}
            />
          </Field>
        </div>

        {save.error && <ErrorBox error={save.error} />}
        {event && save.isSuccess && !dirty && <Notice tone="info">Saved.</Notice>}

        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={save.isPending || (event && !dirty)}>
            {save.isPending ? "Saving…" : event ? "Save changes" : "Create event"}
          </button>
          {event && (
            <button type="button" className="btn btn-secondary" onClick={onNext} disabled={dirty}>
              Next: price tiers <IconArrowRight size={18} />
            </button>
          )}
          {event && dirty && (
            <span className="text-sm text-ink-soft">You have unsaved changes.</span>
          )}
        </div>
      </form>
    </StepCard>
  );
}
