"use client";

import { useActionState, useState } from "react";
import { createDealAction } from "@/app/(app)/actions";
import { ContactSelect } from "./people-picker";
import { CompanyNameField } from "./company-name-field";
import { btnAccent, btnPrimary, Field, FormError, Input, Select, Textarea } from "./ui";
import { DateInput } from "./date-input";

export function DealForm({ companies, preset, quick, today, fromMail, fromNote, contacts = [], contactId }: {
  companies: { id: number; name: string }[];
  preset?: { id: number; name: string } | null;
  // Ansprechpartner: nur wenn die Firma feststeht (aus Firma, Mail oder Notiz)
  contacts?: { id: number; name: string }[];
  contactId?: number | null;
  quick: boolean;
  today: string;
  fromMail?: { id: number; subject: string } | null;
  fromNote?: { id: number; title: string } | null;
}) {
  const [state, action, pending] = useActionState(createDealAction, undefined);
  const [art, setArt] = useState<"produktion" | "nachbearbeitung">("produktion");
  const [postStart, setPostStart] = useState(quick ? today : "");

  return (
    <form action={action} className="flex max-w-xl flex-col gap-4 rounded-2xl bg-surface p-6">
      {fromMail && <input type="hidden" name="mailId" value={fromMail.id} />}
      {fromNote && <input type="hidden" name="activityId" value={fromNote.id} />}
      {quick && <input type="hidden" name="quick" value="1" />}
      {quick && <input type="hidden" name="stage" value="beauftragt" />}

      <Field label="Firma" hint={preset ? undefined : "Aus der Liste wählen oder neuen Namen eingeben"}>
        <CompanyNameField companies={companies} defaultValue={preset?.name} listId="company-names" autoFocus={!preset} placeholder="z. B. Eurowings GmbH" />
      </Field>

      {preset && (
        <Field label="Ansprechpartner" hint="optional">
          <ContactSelect options={contacts} defaultValue={contactId} />
        </Field>
      )}

      <Field label={quick ? "Was ist zu tun?" : "Vorgang"}>
        <Input
          name="title"
          required
          autoFocus={!!preset}
          defaultValue={fromMail?.subject.replace(/^(AW|WG|RE|FW|Fwd):\s*/i, "") ?? fromNote?.title}
          placeholder="z. B. Fotos vom neuen Lager"
        />
      </Field>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-[13px] font-semibold text-muted">Art</legend>
        <input type="hidden" name="art" value={art} />
        <div role="radiogroup" aria-label="Art" className="flex w-fit flex-wrap rounded-full bg-line p-1">
          {([["produktion", "Produktion vor Ort"], ["nachbearbeitung", "Nur Nachbearbeitung"]] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={art === value}
              onClick={() => setArt(value)}
              className={`inline-flex min-h-9 items-center rounded-full px-4 text-[13px] font-semibold ${art === value ? "bg-surface text-ink shadow-sm" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted">
          {art === "produktion"
            ? "Du bist beim Kunden (Dreh, Fotoshooting, Event), danach Nachbearbeitung zu Hause."
            : "Material kommt vom Kunden, du arbeitest nur im Homeoffice (Schnitt, Bildbearbeitung)."}
        </p>
      </fieldset>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-4">
        {art === "produktion" ? (
          <Field label="Produktion am (ungefähr)" hint="Genaue Tage und Uhrzeiten später in der Planung">
            <DateInput name="projectDate" defaultValue={quick ? today : undefined} full />
          </Field>
        ) : (
          <>
            <Field label="Start">
              <DateInput name="postStart" value={postStart} onChange={setPostStart} full />
            </Field>
            <Field label="Abgabe" hint="Arbeitszeiten für den Kalender später in der Planung">
              <DateInput name="postEnd" min={postStart || undefined} full />
            </Field>
          </>
        )}
        <Field label="Betrag netto (€)">
          <Input name="amountNet" className="money" inputMode="decimal" placeholder="optional" />
        </Field>
      </div>

      {!quick && (
        <>
          <Field label="Phase">
            <Select name="stage" defaultValue="anfrage">
              <option value="anfrage">Anfrage</option>
              <option value="angebot">Angebot verschickt</option>
              <option value="beauftragt">Beauftragt</option>
            </Select>
          </Field>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" name="compareOnly" className="h-5 w-5 accent-ink" />
            Vermutlich nur Vergleichsangebot
          </label>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" name="oneOff" defaultChecked className="h-5 w-5 accent-ink" />
            Einmaliges Projekt (keine Erinnerung im nächsten Jahr)
          </label>
          <Field label="Notiz">
            <Textarea name="notes" placeholder="Wer hat angefragt, was ist wichtig?" />
          </Field>
        </>
      )}

      <FormError message={state?.error} />
      <button type="submit" disabled={pending} className={quick ? btnAccent : btnPrimary}>
        {pending ? "Wird angelegt …" : quick ? "Auftrag anlegen" : "Vorgang anlegen"}
      </button>
    </form>
  );
}
