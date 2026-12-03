import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { addDaysIso, dateDe, mapsUrl, todayIso } from "@/lib/format";
import { scheduleBetween } from "@/lib/schedule";
import { estimateAccuracy, postQuestions } from "@/lib/post";
import { PostQuestions } from "@/components/post-questions";
import { Card, Empty, PageHeader } from "@/components/ui";

const WEEKS = 8;
const DAY_W = 28; // Breite einer Tagesspalte in px

function mondayOf(iso: string) {
  const wd = new Date(`${iso}T12:00:00Z`).getUTCDay() || 7;
  return addDaysIso(iso, 1 - wd);
}

function isoWeek(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

// 1,4 → „40 % länger als geplant“
function accuracyText(factor: number) {
  const pct = Math.round((factor - 1) * 100);
  if (Math.abs(pct) < 5) return "etwa so lange wie geplant";
  return pct > 0 ? `${pct} % länger als geplant` : `${-pct} % kürzer als geplant`;
}

export default async function PlanningPage({ searchParams }: PageProps<"/planung">) {
  const { ab } = await searchParams;
  const today = todayIso();
  const start = mondayOf(typeof ab === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ab) ? ab : today);
  const end = addDaysIso(start, WEEKS * 7 - 1);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDaysIso(start, i));
  const [rows, open, accuracy] = await Promise.all([scheduleBetween(start, end), postQuestions(), estimateAccuracy()]);

  const list = (
    <ul className="mt-2 flex flex-col gap-3">
      {rows.map((r) => (
        <li key={r.dealId}>
          <Link href={`/vorgaenge/${r.dealId}`} className="font-semibold hover:underline">{r.company} · {r.title}</Link>
          <span className="block text-muted">
            {r.art === "nachbearbeitung" && r.days.length > 0 && "Homeoffice "}
            {r.days.map((x) => `${dateDe(x.day)} ${x.startTime}–${x.endTime}`).join(", ") || (r.art === "nachbearbeitung" ? "ohne Arbeitszeiten" : "keine Produktionstage")}
            {r.postStart && r.postEnd && ` · Nachbearbeitung ${dateDe(r.postStart)} bis ${dateDe(r.postEnd)}`}
            {r.overrun && <span className="text-danger-ink"> · Ende offen, geschätzt bis {dateDe(r.overrun.to)}</span>}
          </span>
          {r.location && (
            <span className="block text-muted">
              Drehort:{" "}
              {r.hasMap ? <a href={mapsUrl(r.location)} target="_blank" rel="noreferrer" className="text-ink underline">{r.location}</a> : r.location}
            </span>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        area="planung"
        title="Planung"
        sub={`${dateDe(start)} bis ${dateDe(end)} · Produktion kräftig, Nachbearbeitung hell (Kästchen: Arbeitszeit im Homeoffice), Ende offen rot gestrichelt${
          accuracy ? ` · deine Nachbearbeitung dauert im Schnitt ${accuracyText(accuracy.factor)} (${accuracy.count} Projekte)` : ""
        }`}
      >
        <div className="flex items-center gap-1">
          <Link href={`/planung?ab=${addDaysIso(start, -28)}`} aria-label="4 Wochen zurück" className="flex h-10 w-10 items-center justify-center rounded-full bg-surface hover:bg-line">
            <ChevronLeft size={18} aria-hidden="true" />
          </Link>
          <Link href="/planung" className="inline-flex min-h-10 items-center rounded-full bg-surface px-4 text-[13px] font-semibold hover:bg-line">Heute</Link>
          <Link href={`/planung?ab=${addDaysIso(start, 28)}`} aria-label="4 Wochen vor" className="flex h-10 w-10 items-center justify-center rounded-full bg-surface hover:bg-line">
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        </div>
      </PageHeader>

      {open.length > 0 && (
        <Card title="Wie lange brauchst du noch?">
          <PostQuestions items={open} today={today} />
        </Card>
      )}

      {/* Handy: die Zeitachse zeigt nur wenige Tage, die Liste steht deshalb offen davor */}
      {rows.length > 0 && <section aria-label="Produktionen als Liste" className="rounded-2xl bg-surface px-5 py-3 text-sm md:hidden">{list}</section>}

      <Card>
        {rows.length === 0 ? (
          <Empty>In diesem Zeitraum sind keine Produktionen oder Nachbearbeitungen geplant.</Empty>
        ) : (
          <div className="relative overflow-x-auto">
            <div style={{ minWidth: 240 + days.length * DAY_W }}>
              {/* Kopf: Kalenderwochen und Tage */}
              <div className="flex border-b border-line-soft text-[11px] text-muted">
                <div className="sticky left-0 z-10 w-60 shrink-0 bg-surface px-5 py-2 font-semibold">Projekt</div>
                {days.map((d) => {
                  const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
                  return (
                    <div key={d} style={{ width: DAY_W }} className={`shrink-0 py-1 text-center ${wd === 0 || wd === 6 ? "bg-bg" : ""} ${d === today ? "font-bold text-ink" : ""}`}>
                      {wd === 1 && <div className="font-semibold text-ink">KW{isoWeek(d)}</div>}
                      {wd !== 1 && <div>&nbsp;</div>}
                      <div>{Number(d.slice(8))}</div>
                    </div>
                  );
                })}
              </div>
              {rows.map((r) => (
                <div key={r.dealId} className="flex border-b border-line-soft last:border-b-0">
                  <Link href={`/vorgaenge/${r.dealId}`} className="sticky left-0 z-10 w-60 shrink-0 truncate bg-surface px-5 py-2.5 hover:underline">
                    <span className="block truncate text-sm font-semibold">{r.title}</span>
                    <span className="block truncate text-xs text-muted">{r.company}</span>
                  </Link>
                  {days.map((d) => {
                    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
                    const prod = r.days.find((x) => x.day === d);
                    const post = r.postStart && r.postEnd && d >= r.postStart && d <= r.postEnd;
                    const over = !prod && !post && r.overrun && d >= r.overrun.from && d <= r.overrun.to;
                    const home = r.art === "nachbearbeitung";
                    const label = prod
                      ? `${dateDe(d)}: ${home ? "Nachbearbeitung (Homeoffice)" : "Produktion"} ${prod.startTime}–${prod.endTime}`
                      : post
                        ? `${dateDe(d)}: Nachbearbeitung`
                        : over
                          ? `${dateDe(d)}: Nachbearbeitung, Ende offen (geschätzt)`
                          : undefined;
                    return (
                      <div
                        key={d}
                        style={{ width: DAY_W }}
                        className={`relative flex shrink-0 items-center justify-center ${wd === 0 || wd === 6 ? "bg-bg" : ""} `}
                        title={label}
                        role={label ? "img" : undefined}
                        aria-label={label}
                      >
                        {d === today && <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-ink/50" aria-hidden="true" />}
                        {prod && !home && <span className="relative h-6 w-[22px] rounded-[4px] bg-accent" />}
                        {prod && home && <span className="relative h-6 w-[22px] rounded-[4px] bg-accent-soft ring-2 ring-inset ring-accent" />}
                        {!prod && post && <span className="relative h-3 w-full bg-accent-soft ring-1 ring-inset ring-accent/30" />}
                        {over && <span className="relative h-3 w-full border-y-2 border-dashed border-danger bg-danger-soft/60" />}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {rows.length > 0 && (
        <details className="hidden rounded-2xl bg-surface px-5 py-3 text-sm md:block">
          <summary className="cursor-pointer text-[13px] text-muted">Als Liste</summary>
          {list}
        </details>
      )}
    </div>
  );
}
