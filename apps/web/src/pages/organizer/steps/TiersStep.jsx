import { useState } from "react";
import { SECTION_COLORS } from "@ticketing/shared";
import { useAddTier, useDeleteTier, useUpdateTier } from "../../../api/organizer.js";
import {
  ColorSwatches,
  ConfirmButton,
  ErrorBox,
  Field,
  Notice,
  StepCard,
  invalidProps,
} from "../../../components/ui.jsx";
import { IconArrowRight, IconPlus } from "../../../components/icons.jsx";
import { paiseToRupees, rupeesToPaise } from "../../../lib/forms.js";

const nameError = (name) =>
  !name.trim() ? "Name the tier." : name.trim().length > 60 ? "Keep it under 60 characters." : null;
const priceError = (price) =>
  rupeesToPaise(price) === null
    ? "Enter a price in rupees, like 2500 or 2499.50 (max 10,00,000)."
    : null;

function TierRow({ eventId, tier, locked }) {
  const [name, setName] = useState(tier.name);
  const [price, setPrice] = useState(paiseToRupees(tier.priceCents));
  const [color, setColor] = useState(tier.color);
  const update = useUpdateTier(eventId);
  const remove = useDeleteTier(eventId);
  const nErr = nameError(name);
  const pErr = priceError(price);
  const dirty =
    name.trim() !== tier.name || rupeesToPaise(price) !== tier.priceCents || color !== tier.color;
  const idp = `tier-${tier._id}`;

  return (
    <li className="rounded-xl border-2 border-ink bg-paper p-4 sm:p-5">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <Field id={`${idp}-name`} label="Tier name" error={nErr}>
          <input
            id={`${idp}-name`}
            className="input"
            value={name}
            maxLength={60}
            disabled={locked}
            onChange={(e) => setName(e.target.value)}
            {...invalidProps(`${idp}-name`, nErr)}
          />
        </Field>
        <Field id={`${idp}-price`} label="Price (₹)" error={pErr}>
          <input
            id={`${idp}-price`}
            className="input font-mono"
            inputMode="decimal"
            value={price}
            disabled={locked}
            onChange={(e) => setPrice(e.target.value)}
            {...invalidProps(`${idp}-price`, pErr)}
          />
        </Field>
      </div>
      <div className="mt-4">
        <ColorSwatches name={`${idp}-color`} value={color} onChange={setColor} disabled={locked} />
      </div>
      {(update.error || remove.error) && (
        <div className="mt-3">
          <ErrorBox error={update.error ?? remove.error} />
        </div>
      )}
      {!locked && (
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <ConfirmButton
            onConfirm={() => remove.mutate(tier._id)}
            confirmLabel="Delete tier and its seats"
            busy={remove.isPending}
          >
            Delete
          </ConfirmButton>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!dirty || !!nErr || !!pErr || update.isPending}
            onClick={() =>
              update.mutate({
                sectionId: tier._id,
                name: name.trim(),
                priceCents: rupeesToPaise(price),
                color,
              })
            }
          >
            {update.isPending ? "Saving…" : dirty ? "Save tier" : "Saved"}
          </button>
        </div>
      )}
    </li>
  );
}

const firstUnused = (used) =>
  (SECTION_COLORS.find((c) => !used.includes(c.hex)) ?? SECTION_COLORS[0]).hex;

function AddTier({ eventId, usedColors }) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [color, setColor] = useState(() => firstUnused(usedColors));
  const [submitted, setSubmitted] = useState(false);
  const add = useAddTier(eventId);
  const nErr = submitted ? nameError(name) : null;
  const pErr = submitted ? priceError(price) : null;

  const submit = (e) => {
    e.preventDefault();
    setSubmitted(true);
    if (nameError(name) || priceError(price)) return;
    add.mutate(
      { name: name.trim(), priceCents: rupeesToPaise(price), color },
      {
        onSuccess: () => {
          setName("");
          setPrice("");
          setSubmitted(false);
          setColor(firstUnused([...usedColors, color]));
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      className="rounded-xl border-2 border-dashed border-ink/50 p-4 sm:p-5"
    >
      <p className="label-caps mb-3">Add a tier</p>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <Field id="new-tier-name" label="Tier name" error={nErr}>
          <input
            id="new-tier-name"
            className="input"
            value={name}
            maxLength={60}
            placeholder="e.g. Balcony"
            onChange={(e) => setName(e.target.value)}
            {...invalidProps("new-tier-name", nErr)}
          />
        </Field>
        <Field id="new-tier-price" label="Price (₹)" error={pErr}>
          <input
            id="new-tier-price"
            className="input font-mono"
            inputMode="decimal"
            value={price}
            placeholder="1500"
            onChange={(e) => setPrice(e.target.value)}
            {...invalidProps("new-tier-price", pErr)}
          />
        </Field>
      </div>
      <div className="mt-4">
        <ColorSwatches name="new-tier-color" value={color} onChange={setColor} />
      </div>
      {add.error && (
        <div className="mt-3">
          <ErrorBox error={add.error} />
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <button className="btn btn-primary btn-sm" disabled={add.isPending}>
          <IconPlus size={16} /> {add.isPending ? "Adding…" : "Add tier"}
        </button>
      </div>
    </form>
  );
}

export function TiersStep({ event, sections, locked, onNext }) {
  return (
    <StepCard
      title="Price tiers"
      intro="Each tier has its own price and colour on the seat map. Tiers are stacked from the stage backwards in this order."
    >
      {locked && (
        <Notice tone="info" title="Locked while on sale">
          Tiers cannot change after publishing, because orders already use these prices.
        </Notice>
      )}
      {sections.length === 0 ? (
        <p className="text-ink-soft">No tiers yet. Add the first one below.</p>
      ) : (
        <ul className="space-y-4">
          {sections.map((s) => (
            <TierRow key={s._id} eventId={event._id} tier={s} locked={locked} />
          ))}
        </ul>
      )}
      {!locked && <AddTier eventId={event._id} usedColors={sections.map((s) => s.color)} />}
      <div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onNext}
          disabled={!sections.length}
        >
          Next: seat map <IconArrowRight size={18} />
        </button>
      </div>
    </StepCard>
  );
}
