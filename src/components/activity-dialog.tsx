"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, ChevronUp, ExternalLink, PhoneMissed, X } from "lucide-react";
import { addActivityAction } from "@/app/(app)/actions";
import { PeoplePicker, type PickPerson } from "./people-picker";
import { WhenField } from "./when-field";
import { RunningDot } from "./timeline";
import { btnPrimary, btnQuiet, FormError, Textarea } from "./ui";
import { DateInput } from "./date-input";

export type ActivityKind = "notiz" | "anruf";

// Datum in Ortszeit, für die Schnellknöpfe der Wiedervorlage
function inDays(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}
function nextMonday() {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return d.toLocaleDateString("sv-SE");
}

const pill = (on: boolean) =>
  `inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink ${
    on ? "border-ink bg-ink text-surface" : "border-line bg-surface text-muted"
  }`;

type ActivityProps = {
  companyId: number | null;
  dealId: number | null;
  // laufende Vorgänge der Firma; nur ohne festen Vorgang
  projects?: { id: number; title: string }[];
  title?: string;
  initialKind: ActivityKind;
  // Hinweis oben, z. B. „Keine Nummer hinterlegt“
  notice?: string;
  // angerufene Person, für „… telefonisch nicht erreicht“
  person?: string;
  // „Mit wem?“: Kontakte der Firma; vorausgewählt z. B. die angerufene Person
  people?: PickPerson[];
  initialPeople?: number[];
};

// Offene Fenster liegen außerhalb der Seiten (ActivityWindows im Layout): Getipptes bleibt beim Seitenwechsel stehen
type Pdf = { url: string; title: string };
type Store = { windows: { id: number; props: ActivityProps }[]; pdf: Pdf | null };
const EMPTY: Store = { windows: [], pdf: null };
let store = EMPTY;
let nextId = 1;
const withText = new Set<number>();
const listeners = new Set<() => void>();
const setStore = (next: Store) => {
  store = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

// Neues Fenster für Notiz oder Anruf; leere Fenster werden ersetzt, angefangene bleiben offen
export function openActivity(props: ActivityProps) {
  setStore({ ...store, windows: [...store.windows.filter((w) => withText.has(w.id)), { id: nextId++, props }] });
}
function closeActivity(id: number) {
  withText.delete(id);
  setStore({ ...store, windows: store.windows.filter((w) => w.id !== id) });
}

// Ist am Rechner gerade ein Notizfenster offen, erscheint das PDF daneben statt in einem neuen Tab (true = übernommen)
export function openPdfBeside(pdf: Pdf): boolean {
  if (!store.windows.length || !window.matchMedia("(min-width: 768px)").matches) return false;
  setStore({ ...store, pdf });
  return true;
}

export function ActivityWindows() {
  const { windows, pdf } = useSyncExternalStore(subscribe, () => store, () => EMPTY);
  return (
    <>
      {pdf && <PdfPanel key={pdf.url} pdf={pdf} onClose={() => setStore({ ...store, pdf: null })} />}
      {windows.map((w, i) => (
        <ActivityWindow key={w.id} id={w.id} offset={i} {...w.props} />
      ))}
    </>
  );
}

const iconButton = "pointer-coarse:h-11 pointer-coarse:w-11 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-bg hover:text-ink";

function PdfPanel({ pdf, onClose }: { pdf: Pdf; onClose: () => void }) {
  return (
    <section aria-label={pdf.title} className="fixed inset-y-4 left-4 z-50 flex w-[min(760px,calc(100vw-500px))] min-w-[340px] flex-col overflow-hidden rounded-3xl bg-surface shadow-2xl ring-1 ring-line">
      <div className="flex items-center gap-1 py-2 pl-5 pr-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-bold">{pdf.title}</h2>
        <a href={pdf.url} target="_blank" rel="noreferrer" aria-label="In neuem Tab öffnen" title="In neuem Tab öffnen" className={iconButton}>
          <ExternalLink size={16} aria-hidden="true" />
        </a>
        <button type="button" onClick={onClose} aria-label="PDF schließen" title="Schließen" className={iconButton}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <iframe src={`${pdf.url}#navpanes=0&view=FitH`} title={pdf.title} className="w-full flex-1 border-0 bg-bg" />
    </section>
  );
}

const MARGIN = 8;

// Bewegliches Fenster für Notiz oder Anruf, mit Zuordnung zum Vorgang und optionaler Wiedervorlage.
// Die Seite dahinter bleibt bedienbar. Am Rechner an der Kopfzeile verschiebbar, am Handy unten angeheftet; überall einklappbar.
function ActivityWindow({ id, offset, companyId, dealId, projects = [], title, initialKind, notice, person, people = [], initialPeople = [] }: ActivityProps & { id: number; offset: number }) {
  const [state, action, pending] = useActionState(addActivityAction.bind(null, { companyId, dealId }), undefined);
  const [kind, setKind] = useState<ActivityKind>(initialKind);
  const [target, setTarget] = useState(projects[0] ? String(projects[0].id) : "");
  const [followUp, setFollowUp] = useState("");
  const [text, setText] = useState("");
  const [small, setSmall] = useState(false);
  // Schließen mit angefangenem Text fragt nach
  const [ask, setAsk] = useState(false);
  // null = Startplatz unten rechts
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const grab = useRef<{ dx: number; dy: number } | null>(null);
  const submitted = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const unreached = useRef<HTMLInputElement>(null);

  const write = (value: string) => {
    setText(value);
    setAsk(false);
    if (value.trim()) withText.add(id);
    else withText.delete(id);
  };
  const requestClose = () => {
    if (!text.trim()) return closeActivity(id);
    setSmall(false);
    setAsk(true);
  };

  // Ein Tipp: als Anruf „telefonisch nicht erreicht“ speichern; schon Getipptes wird angehängt
  const notReached = () => {
    const prefix = `${person ? `${person} telefonisch` : "Telefonisch"} nicht erreicht`;
    const typed = text.trim();
    flushSync(() => {
      write(typed ? `${prefix}. ${typed}` : prefix);
      setKind("anruf");
    });
    if (unreached.current) unreached.current.value = "1";
    form.current?.requestSubmit();
  };

  useEffect(() => {
    if (submitted.current && !pending && state && !state.error) closeActivity(id);
  }, [pending, state, id]);

  // Immer ganz im Bild halten, auch wenn das Fenster wächst oder der Browser kleiner wird
  const inView = (x: number, y: number) => {
    const box = form.current;
    if (!box) return { x, y };
    return {
      x: Math.max(MARGIN, Math.min(x, window.innerWidth - box.offsetWidth - MARGIN)),
      y: Math.max(MARGIN, Math.min(y, window.innerHeight - box.offsetHeight - MARGIN)),
    };
  };
  useEffect(() => {
    const box = form.current;
    if (!box) return;
    const keep = () =>
      setPos((p) => {
        if (!p) return p;
        const next = inView(p.x, p.y);
        return next.x === p.x && next.y === p.y ? p : next;
      });
    const observer = new ResizeObserver(keep);
    observer.observe(box);
    window.addEventListener("resize", keep);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", keep);
    };
  }, []);

  const startDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button") || !window.matchMedia("(min-width: 768px)").matches) return;
    const box = form.current!.getBoundingClientRect();
    grab.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const drag = (e: ReactPointerEvent<HTMLElement>) => {
    if (grab.current) setPos(inView(e.clientX - grab.current.dx, e.clientY - grab.current.dy));
  };
  const endDrag = () => {
    grab.current = null;
  };

  const quick = [
    { label: "morgen", value: inDays(1) },
    { label: "in 3 Tagen", value: inDays(3) },
    { label: "nächste Woche", value: nextMonday() },
  ];

  const heading = kind === "anruf" ? "Anruf festhalten" : "Notiz festhalten";
  return (
    <form
      ref={form}
      action={action}
      onSubmit={() => (submitted.current = true)}
      role="dialog"
      aria-label={heading}
      // Escape nur, wenn der Fokus im Fenster liegt; auf der Seite dahinter gehört die Taste anderen
      onKeyDown={(e) => e.key === "Escape" && requestClose()}
      style={
        {
          "--x": pos ? `${pos.x}px` : "auto",
          "--y": pos ? `${pos.y}px` : "auto",
          "--r": pos ? "auto" : `${24 + offset * 28}px`,
          "--b": pos ? "auto" : `${24 + offset * 28}px`,
        } as CSSProperties
      }
      className={`fixed inset-x-2 z-[60] flex flex-col overflow-hidden rounded-3xl bg-surface shadow-2xl ring-1 ring-line md:bottom-[var(--b)] md:left-[var(--x)] md:right-[var(--r)] md:top-[var(--y)] md:max-h-[calc(100dvh-48px)] md:w-[440px] ${
        small ? "bottom-[calc(72px+env(safe-area-inset-bottom))]" : "bottom-2 max-h-[85dvh]"
      }`}
    >
      <div
        onPointerDown={startDrag}
        onPointerMove={drag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={(e) => !(e.target as HTMLElement).closest("button") && setSmall(!small)}
        title="Zum Verschieben ziehen"
        className="flex shrink-0 select-none items-start gap-1 py-3 pl-6 pr-4 md:cursor-move md:touch-none"
      >
        <div className="min-w-0 flex-1 pt-1">
          <h2 className="text-base font-bold">{heading}</h2>
          {title && <p className="truncate text-sm text-muted">{title}</p>}
          {notice && !small && <p className="mt-1 text-sm text-danger-ink">{notice}</p>}
        </div>
        <button type="button" onClick={() => setSmall(!small)} aria-expanded={!small} aria-label={small ? "Aufklappen" : "Einklappen"} title={small ? "Aufklappen" : "Einklappen"} className={iconButton}>
          {small ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
        </button>
        <button type="button" onClick={requestClose} aria-label="Schließen" title="Schließen" className={iconButton}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {/* eingeklappt nur versteckt, damit alle Eingaben erhalten bleiben */}
      <div className={small ? "hidden" : "flex min-h-0 flex-col gap-4 overflow-y-auto px-6 pb-4"}>
        <div role="radiogroup" aria-label="Art" className="flex gap-1.5">
          {(["notiz", "anruf"] as const).map((k) => (
            <label key={k} className={pill(kind === k)}>
              <input type="radio" name="type" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
              {k === "anruf" ? "Anruf" : "Notiz"}
            </label>
          ))}
        </div>

        <PeoplePicker people={people} initial={initialPeople} />
        <WhenField />

        <label>
          <span className="sr-only">Text</span>
          <Textarea name="body" rows={7} value={text} onChange={(e) => write(e.target.value)} required autoFocus placeholder={kind === "anruf" ? "Worum ging es im Gespräch?" : "Notiz …"} className="resize-y max-sm:h-36" />
        </label>

        {!dealId && projects.length > 0 && (
          <div role="radiogroup" aria-label="Zuordnen zu" className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-muted">Zu:</span>
            {[...projects.map((p) => ({ value: String(p.id), label: p.title })), { value: "", label: "Nur Firma" }].map((o) => (
              <label key={o.value || "firma"} className={pill(target === o.value)}>
                <input type="radio" name="dealId" value={o.value} checked={target === o.value} onChange={() => setTarget(o.value)} className="sr-only" />
                {o.value && <RunningDot />}
                {o.label}
              </label>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold">
            Wiedervorlage <span className="font-normal text-muted">optional, legt eine Aufgabe an</span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {quick.map((q) => (
              <button key={q.label} type="button" onClick={() => setFollowUp(followUp === q.value ? "" : q.value)} className={pill(followUp === q.value)}>
                {q.label}
              </button>
            ))}
            <DateInput value={followUp} onChange={setFollowUp} aria-label="Wiedervorlage am" small />
            {followUp && (
              <button type="button" onClick={() => setFollowUp("")} className="text-[13px] text-muted hover:text-ink">
                keine
              </button>
            )}
          </div>
          <input type="hidden" name="followUp" value={followUp} />
        </div>

        <input ref={unreached} type="hidden" name="unreached" defaultValue="" />
        <FormError message={state?.error} />
      </div>

      {/* Speichern bleibt sichtbar, auch wenn der Inhalt scrollt */}
      {ask ? (
        <div role="alert" className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line-soft px-6 py-3">
          <span className="mr-auto text-sm font-semibold">Text verwerfen?</span>
          <button type="button" onClick={() => closeActivity(id)} className={btnQuiet}>Verwerfen</button>
          <button type="button" autoFocus onClick={() => setAsk(false)} className={btnPrimary}>Weiter schreiben</button>
        </div>
      ) : (
        <div className={small ? "hidden" : "flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line-soft px-6 py-3"}>
          {kind === "anruf" && (
            <button type="button" disabled={pending} onClick={notReached} className={`${btnQuiet} mr-auto`}>
              <PhoneMissed size={15} aria-hidden="true" /> Nicht erreicht
            </button>
          )}
          <button type="submit" disabled={pending} className={btnPrimary}>
            {pending ? "Speichert …" : "Speichern"}
          </button>
        </div>
      )}
    </form>
  );
}
