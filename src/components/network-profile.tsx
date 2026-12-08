"use client";

import { useState, useTransition } from "react";
import { Plus, Star, Trash2 } from "lucide-react";
import { setRatingAction } from "@/app/(app)/actions";
import { blockRequestAction, deleteProfileAction, extendRequestAction, markSeenAction, resolveChangeAction, saveManualRatesAction, setArchivedAction } from "@/app/(app)/netzwerk-actions";
import type { Change } from "@/lib/network";
import { SERVICES, serviceByKey, type ProfileData } from "@/lib/network-fields";
import { btnPrimary, btnQuiet, Field, FormError, Input, Select } from "./ui";

// „1.250,50“ → 1250.5; leer → undefined; unlesbar → NaN
const num = (v: string) => (v.trim() ? Number(v.replace(/[€\s]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")) : undefined);
const show = (v: number | undefined) => (v === undefined ? "" : String(v).replace(".", ","));

// Preise selbst eintragen, z. B. aus einer Mail
export function ManualRates({ companyId, data }: { companyId: number; data: ProfileData | null }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(data?.leistungen[0]?.key ?? SERVICES[0].key);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const [extra, setExtra] = useState(0);
  if (!open) return <button type="button" onClick={() => setOpen(true)} className={btnQuiet}>Preise selbst eintragen</button>;

  const service = serviceByKey(key)!;
  const known = data?.leistungen.find((s) => s.key === key);
  const rows = (known?.eigene.length ?? 0) + extra;
  const save = (form: FormData) =>
    start(async () => {
      const text = (name: string) => String(form.get(name) ?? "").trim();
      const preise = Object.fromEntries(service.prices.map((p) => [p.key, num(text(`p_${p.key}`))] as const).filter(([, v]) => v !== undefined)) as Record<string, number>;
      const eigene = Array.from({ length: rows }, (_, i) => ({ text: text(`e_text_${i}`), preis: num(text(`e_preis_${i}`)) as number, einheit: text(`e_einheit_${i}`) || undefined })).filter((e) => e.text || e.preis !== undefined);
      const result = await saveManualRatesAction(companyId, { key, preise, eigene, tagStunden: num(text("tagStunden")), preisNotiz: text("preisNotiz") });
      setError(result.error);
      if (!result.error) setOpen(false);
    });

  return (
    <form key={key} action={save} className="flex w-full flex-col gap-4 rounded-2xl bg-bg p-4">
      <Field label="Leistung">
        <Select value={key} onChange={(e) => { setKey(e.target.value); setExtra(0); }}>
          {SERVICES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </Select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {service.prices.map((p) => (
          <Field key={p.key} label={`${p.label} (€ netto)`}><Input name={`p_${p.key}`} inputMode="decimal" defaultValue={show(known?.preise[p.key])} className="money" /></Field>
        ))}
        <Field label="Stunden pro Tagessatz"><Input name="tagStunden" inputMode="decimal" defaultValue={show(data?.tagStunden)} placeholder="leer = unbekannt" /></Field>
        <Field label="Notiz zu den Preisen"><Input name="preisNotiz" defaultValue={data?.preisNotiz ?? ""} placeholder="z. B. aus Mail vom 03.11." maxLength={1000} /></Field>
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="grid grid-cols-[1fr_90px] gap-2 sm:grid-cols-[1fr_110px_130px]">
          <Input name={`e_text_${i}`} aria-label="Eigene Leistung" placeholder="z. B. 10 Reels" defaultValue={known?.eigene[i]?.text} maxLength={120} />
          <Input name={`e_preis_${i}`} aria-label="Preis netto" placeholder="€ netto" inputMode="decimal" defaultValue={show(known?.eigene[i]?.preis)} className="money" />
          <Input name={`e_einheit_${i}`} aria-label="Einheit" placeholder="pro Monat" defaultValue={known?.eigene[i]?.einheit} maxLength={40} className="max-sm:col-span-2" />
        </div>
      ))}
      <div><button type="button" onClick={() => setExtra(extra + 1)} className="inline-flex min-h-9 items-center gap-1.5 text-[13px] font-semibold"><Plus size={15} aria-hidden="true" /> Eigene Zeile</button></div>
      <FormError message={error} />
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className={btnPrimary}>{pending ? "Speichert …" : "Speichern"}</button>
        <button type="button" onClick={() => setOpen(false)} className={btnQuiet}>Abbrechen</button>
      </div>
    </form>
  );
}

// „Bisher … / Neu …“: Stammdaten ändern sich nur mit deinem Klick
export function ChangeList({ companyId, changes }: { companyId: number; changes: Change[] }) {
  const [pending, start] = useTransition();
  const resolve = (field: Change["field"], accept: boolean) => start(() => resolveChangeAction(companyId, field, accept));
  return (
    <ul className="flex flex-col gap-2">
      {changes.map((c) => (
        <li key={c.field} className="flex flex-wrap items-center gap-3 rounded-xl bg-danger-soft px-4 py-3 text-sm">
          <div className="min-w-0 flex-[1_1_260px]">
            <p className="font-semibold text-danger-ink">{c.label} weicht ab</p>
            <p className="break-words">Bisher: {c.old || "leer"}</p>
            <p className="break-words">Neu: <strong>{c.next}</strong></p>
            {c.locked && <p className="text-xs text-muted">Diese Angabe führt Lexware. Bitte dort ändern, das CRM übernimmt sie beim nächsten Abgleich.</p>}
          </div>
          {c.locked ? (
            <button type="button" disabled={pending} onClick={() => resolve(c.field, false)} className={btnQuiet}>Erledigt</button>
          ) : (
            <>
              <button type="button" disabled={pending} onClick={() => resolve(c.field, true)} className={btnPrimary}>Übernehmen</button>
              <button type="button" disabled={pending} onClick={() => resolve(c.field, false)} className={btnQuiet}>Behalten</button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

// Eigene Bewertung mit einem Klick; nochmal auf denselben Stern nimmt sie zurück
export function StarPicker({ companyId, value }: { companyId: number; value: number | null }) {
  const [pending, start] = useTransition();
  return (
    <div role="group" aria-label="Deine Bewertung" className="inline-flex items-center">
      {[1, 2, 3, 4, 5].map((i) => (
        <button key={i} type="button" disabled={pending} aria-label={`${i} ${i === 1 ? "Stern" : "Sterne"}`} aria-pressed={value === i} onClick={() => start(() => setRatingAction(companyId, value === i ? null : i, null))} className="flex h-9 w-8 items-center justify-center pointer-coarse:h-11">
          <Star size={18} aria-hidden="true" className={value !== null && i <= value ? "fill-[#F5B400] text-[#F5B400]" : "text-muted"} />
        </button>
      ))}
    </div>
  );
}

export function RequestTools({ requestId }: { requestId: number }) {
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" disabled={pending} onClick={() => start(() => extendRequestAction(requestId))} className={btnQuiet}>Verlängern</button>
      <button type="button" disabled={pending} onClick={() => start(() => blockRequestAction(requestId))} className={btnQuiet}>Link sperren</button>
    </>
  );
}

export function SeenButton({ companyId }: { companyId: number }) {
  const [pending, start] = useTransition();
  return <button type="button" disabled={pending} onClick={() => start(() => markSeenAction(companyId))} className={btnQuiet}>Gesehen</button>;
}

// Archivieren und Löschen; gelöscht wird erst nach Rückfrage
export function ProfileTools({ companyId, name, archived, deletable, requested }: { companyId: number; name: string; archived: boolean; deletable: boolean; requested: boolean }) {
  const [ask, setAsk] = useState(false);
  const [pending, start] = useTransition();
  if (ask) {
    return (
      <div role="alert" className="flex w-full flex-col gap-3 rounded-xl bg-danger-soft px-4 py-3 text-sm">
        <p>
          <strong>Profil von {name} löschen?</strong> Angaben, Preise (auch frühere) und Steuerdaten sind danach weg.
          {deletable ? " Der Lieferant hat keine Projekte und ist nicht in Lexware, du kannst ihn auch ganz löschen, mit Kontakt, Notizen und Aufgaben." : " Der Lieferant selbst bleibt, weil er Projekte hat oder in Lexware ist."}
          {" "}Mails in Outlook bleiben davon unberührt.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pending} onClick={() => start(() => deleteProfileAction(companyId, false))} className={btnPrimary}>Nur Profil löschen</button>
          {deletable && <button type="button" disabled={pending} onClick={() => start(() => deleteProfileAction(companyId, true))} className={btnPrimary}>Lieferant ganz löschen</button>}
          <button type="button" onClick={() => setAsk(false)} className={btnQuiet}>Abbrechen</button>
        </div>
      </div>
    );
  }
  return (
    <>
      <button type="button" disabled={pending} onClick={() => start(() => setArchivedAction(companyId, !archived))} className={btnQuiet}>{archived ? "Aus dem Archiv holen" : "Archivieren"}</button>
      <button type="button" onClick={() => setAsk(true)} className={requested ? btnPrimary : btnQuiet}><Trash2 size={14} aria-hidden="true" /> Profil löschen</button>
    </>
  );
}
