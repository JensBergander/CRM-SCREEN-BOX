"use client";

import { useEffect, useState, useTransition } from "react";
import { CalendarDays, Home, MapPin, Plus, Trash2 } from "lucide-react";
import { loadPlanningAction, savePlanningAction, type Planning } from "@/app/(app)/actions";
import { addDaysIso, dateDe, mapsUrl } from "@/lib/format";
import { HOME } from "@/lib/home";
import { btnPrimary, btnQuiet, Field, FormError, Input } from "./ui";
import { DateInput } from "./date-input";
import { PlaceInput } from "./place-input";

type Day = Planning["days"][number];

// Arbeitstage (Mo–Fr) zwischen zwei Daten, beide eingeschlossen
function workdays(from: string, to: string) {
  if (!from || !to || to < from) return 0;
  let n = 0;
  for (let d = from; d <= to; d = addDaysIso(d, 1)) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}

function nextWorkday(iso: string) {
  let d = addDaysIso(iso, 1);
  while ([0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDaysIso(d, 1);
  return d;
}

export function PlanningForm({ dealId, initial, onSaved, onLater }: {
  dealId: number;
  initial: Planning;
  onSaved?: () => void;
  onLater?: () => void;
}) {
  const [art, setArt] = useState(initial.art);
  const home = art === "nachbearbeitung";
  const [location, setLocation] = useState(initial.location);
  // Adresse und Koordinaten gelten nur, solange der Text der Auswahl nicht verändert wird
  const [place, setPlace] = useState(initial.place);
  const [days, setDays] = useState<Day[]>(initial.days);
  const [block, setBlock] = useState(initial.blockContinuous);
  const lastDay = [...days].sort((a, b) => a.day.localeCompare(b.day)).at(-1)?.day ?? "";
  const [postStart, setPostStart] = useState(initial.postStart ?? "");
  const [postEnd, setPostEnd] = useState(initial.postEnd ?? "");
  const [touchedPostStart, setTouchedPostStart] = useState(!!initial.postStart);
  const [result, setResult] = useState<{ error?: string; calendarError?: string | null; ok?: boolean } | null>(
    initial.calendarError ? { calendarError: initial.calendarError } : null,
  );
  const [pending, startTransition] = useTransition();
  // Neuer Produktionstag bei Anfrage/Angebot: vor dem Speichern fragen, ob der Auftrag bestätigt ist
  const [asking, setAsking] = useState(false);

  // Nachbearbeitung startet nach einer Produktion am nächsten Arbeitstag nach dem letzten Drehtag,
  // ohne Produktion mit der ersten Arbeitszeit
  const firstDay = [...days].sort((a, b) => a.day.localeCompare(b.day))[0]?.day ?? "";
  const suggestedStart = home ? firstDay : lastDay ? nextWorkday(lastDay) : "";
  const effectivePostStart = touchedPostStart ? postStart : suggestedStart;

  // Erfahrungswert: dauert die Postproduktion meist länger als geplant, realistischeres Ende vorschlagen
  const realistic = (() => {
    const f = initial.accuracy?.factor;
    if (!f || f < 1.1 || !effectivePostStart || !postEnd || postEnd < effectivePostStart) return null;
    const planned = Math.round((Date.parse(postEnd) - Date.parse(effectivePostStart)) / 86_400_000) + 1;
    const suggestion = addDaysIso(effectivePostStart, Math.ceil(planned * f) - 1);
    return suggestion > postEnd ? suggestion : null;
  })();

  const update = (i: number, patch: Partial<Day>) => setDays(days.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const addDay = () => {
    const prev = days.at(-1);
    setDays([
      ...days,
      prev
        ? { day: prev.day ? addDaysIso(prev.day, 1) : "", startTime: prev.startTime, endTime: prev.endTime }
        : home ? { day: "", startTime: "17:00", endTime: "21:00" } : { day: "", startTime: "09:00", endTime: "17:00" },
    ]);
  };

  const newDay = days.some((d) => d.day && !d.id);
  const save = (beauftragen = false) =>
    startTransition(async () => {
      setAsking(false);
      const r = await savePlanningAction(dealId, {
        art,
        location,
        place,
        localPlaces: [],
        days: days.filter((d) => d.day),
        postStart: effectivePostStart || null,
        postEnd: postEnd || null,
        blockContinuous: home ? false : block,
      }, beauftragen);
      setResult({ ...r, ok: !r.error });
      if (!r.error && !r.calendarError) onSaved?.();
    });

  return (
    <div className="flex flex-col gap-5">
      <div role="radiogroup" aria-label="Art des Auftrags" className="flex w-fit flex-wrap rounded-full bg-line p-1">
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

      <section className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          {home ? <Home size={16} aria-hidden="true" /> : <CalendarDays size={16} aria-hidden="true" />}
          {home ? "Arbeitszeiten im Homeoffice" : "Produktion"}
          <span className="text-xs font-normal text-muted">kommt in den Kalender von office@</span>
        </h3>
        {home ? (
          <p className="text-xs text-muted">Material kommt vom Kunden. Im Kalender als „Nachbearbeitung“ mit Ort {HOME.label}, ohne Website-Event.</p>
        ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`location-${dealId}`} className="text-[13px] font-semibold text-muted">Drehort</label>
          <PlaceInput
            id={`location-${dealId}`}
            value={location}
            onChange={(text) => {
              setLocation(text);
              setPlace(null);
            }}
            onPick={(p) => {
              setLocation(p.label);
              setPlace({ street: p.street, zip: p.zip, city: p.city, country: p.country, lat: p.lat, lng: p.lng });
            }}
            local={initial.localPlaces}
            placeholder="Ort, Firma oder Adresse suchen, oder z. B. Studio"
          />
          {location.trim() && (
            <p className="flex items-center gap-1.5 text-xs text-muted">
              {place ? (
                <>
                  <MapPin size={13} aria-hidden="true" /> Mit Karte und Navigation im Kalender ·
                  <a href={mapsUrl(location)} target="_blank" rel="noreferrer" className="font-semibold text-ink underline">In Google Maps öffnen</a>
                </>
              ) : (
                "ohne Karte: aus der Liste wählen, damit der Termin Karte und Navigation bekommt"
              )}
            </p>
          )}
        </div>
        )}
        <div className="flex flex-col gap-2">
          {days.map((d, i) => (
            <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <label className="flex items-center gap-2">
                <span className="sr-only">Datum</span>
                <DateInput value={d.day} onChange={(day) => update(i, { day })} required />
              </label>
              <span className="flex items-center gap-2">
                <label>
                  <span className="sr-only">von</span>
                  <Input type="time" value={d.startTime} onChange={(e) => update(i, { startTime: e.target.value })} className="w-auto" />
                </label>
                <span className="text-muted">–</span>
                <label>
                  <span className="sr-only">bis</span>
                  <Input type="time" value={d.endTime} onChange={(e) => update(i, { endTime: e.target.value })} className="w-auto" />
                </label>
                <button type="button" onClick={() => setDays(days.filter((_, j) => j !== i))} aria-label={home ? "Arbeitszeit entfernen" : "Produktionstag entfernen"} className="flex h-10 w-10 items-center justify-center rounded-full text-muted hover:bg-bg hover:text-ink">
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </span>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={addDay} className={btnQuiet}>
              <Plus size={14} aria-hidden="true" /> {days.length ? "Weiterer Tag" : home ? "Arbeitszeit" : "Produktionstag"}
            </button>
            {days.length > 1 && !home && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} className="h-5 w-5 accent-ink" />
                Durchgehend blocken (ein Termin vom ersten bis zum letzten Tag)
              </label>
            )}
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">
          Nachbearbeitung{" "}
          <span className="text-xs font-normal text-muted">
            {home ? "Zeitraum bis zur Abgabe, für Planung und Auswertung" : "zu Hause, nur für deine Planung, nicht im Kalender"}
          </span>
        </h3>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Starttag">
            <DateInput
              value={effectivePostStart}
              onChange={(day) => {
                setTouchedPostStart(true);
                setPostStart(day);
              }}
            />
          </Field>
          <Field label="Abgabe">
            <DateInput value={postEnd} min={effectivePostStart || undefined} onChange={setPostEnd} />
          </Field>
          {effectivePostStart && postEnd && (
            <span className="pb-3 text-sm text-muted">
              {workdays(effectivePostStart, postEnd)} Arbeitstage · {dateDe(effectivePostStart)} bis {dateDe(postEnd)}
            </span>
          )}
        </div>
        {realistic && (
          <p className="flex flex-wrap items-center gap-2 rounded-xl bg-accent-soft/60 px-4 py-3 text-sm">
            <span className="flex-1">
              Deine Nachbearbeitung dauert im Schnitt {Math.round((initial.accuracy!.factor - 1) * 100)} % länger als geplant
              ({initial.accuracy!.count} Projekte). Realistisch wäre bis {dateDe(realistic)}.
            </span>
            <button type="button" onClick={() => setPostEnd(realistic)} className={btnQuiet}>Übernehmen</button>
          </p>
        )}
      </section>

      {result?.error && <FormError message={result.error} />}
      {result?.calendarError && (
        <FormError message={`Gespeichert, aber der Kalender konnte nicht aktualisiert werden: ${result.calendarError} Die App versucht es automatisch erneut.`} />
      )}
      {result?.ok && !result.calendarError && <p role="status" className="text-sm text-muted">Gespeichert{days.length ? ", Kalender aktualisiert" : ""}.</p>}

      {asking ? (
        <div role="alertdialog" aria-label="Ist der Auftrag bestätigt?" className="flex flex-col gap-3 rounded-2xl border border-line bg-bg p-4">
          <div>
            <p className="font-semibold">Ist der Auftrag bestätigt?</p>
            <p className="text-sm text-muted">Bei „Ja“ wandert der Vorgang auf „Beauftragt“: Der Kalendertermin ist dann fest{home ? "" : ", und das Event kommt auf die Website"}.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => save(true)} disabled={pending} className={btnPrimary}>Ja, beauftragt</button>
            <button type="button" onClick={() => save(false)} disabled={pending} className={btnQuiet}>Nein, nur Termin speichern</button>
            <button type="button" onClick={() => setAsking(false)} disabled={pending} className={btnQuiet}>Abbrechen</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => (initial.unconfirmed && newDay ? setAsking(true) : save())} disabled={pending} className={btnPrimary}>
            {pending ? "Speichert …" : "Speichern"}
          </button>
          {onLater && <button type="button" onClick={onLater} className={btnQuiet}>Später</button>}
        </div>
      )}
    </div>
  );
}

// „Produktion planen“ als Fenster, z. B. direkt nach dem Verschieben auf „Beauftragt“
export function PlanningDialog({ dealId, title, onClose }: { dealId: number; title: string; onClose: () => void }) {
  const [initial, setInitial] = useState<Planning | null>(null);
  const [, startLoading] = useTransition();
  useEffect(() => {
    startLoading(async () => setInitial(await loadPlanningAction(dealId)));
  }, [dealId]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Termine planen">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-4 overflow-auto rounded-3xl bg-surface p-6">
        <div>
          <h2 className="text-lg font-bold">Termine planen</h2>
          <p className="text-sm text-muted">{title}</p>
        </div>
        {initial ? <PlanningForm dealId={dealId} initial={initial} onSaved={onClose} onLater={onClose} /> : <p className="text-sm text-muted">Lädt …</p>}
      </div>
    </div>
  );
}

// Öffnet „Produktion planen“ einmal automatisch, z. B. nach dem Anlegen eines Schnellauftrags
export function AutoPlanningDialog({ dealId, title }: { dealId: number; title: string }) {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <PlanningDialog
      dealId={dealId}
      title={title}
      onClose={() => {
        setOpen(false);
        window.history.replaceState(null, "", window.location.pathname);
      }}
    />
  );
}
