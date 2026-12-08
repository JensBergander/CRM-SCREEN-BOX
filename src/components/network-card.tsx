import type { ReactNode } from "react";
import { dateDe, todayIso } from "@/lib/format";
import { distanceKm, networkCard, requestState } from "@/lib/network";
import { COUNTRIES, EMPLOYMENT, LEVELS, price, RADIUS, ratesOf, serviceByKey, serviceName, splitTags, taxMissing, type ProfileData } from "@/lib/network-fields";
import { serviceTagOptions } from "@/lib/service-tags";
import { ChangeList, ManualRates, ProfileTools, RemoveService, RequestTools, SeenButton, StarPicker } from "./network-profile";
import { RequestButton } from "./network-request";
import { Badge, Card, Money } from "./ui";

const yes = (v: boolean | undefined) => (v === undefined ? null : v ? "ja" : "nein");
const iso = (d: Date) => dateDe(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d));

function Out({ href }: { href?: string }) {
  return href ? <a href={href} target="_blank" rel="noreferrer noopener" className="break-all underline underline-offset-2">{href.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a> : null;
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  const shown = items.filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!shown.length) return null;
  return (
    <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1.5 text-[13px]">
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 whitespace-pre-line break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Services({ data, companyId }: { data: ProfileData; companyId: number }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {data.leistungen.map((s) => (
        <section key={s.key} className="rounded-xl bg-bg px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-x-2">
            <h3 className="text-sm font-semibold">{serviceName(s)}</h3>
            <RemoveService companyId={companyId} service={s.key} name={serviceName(s)} />
          </div>
          <p className="text-xs text-muted">{[s.niveau && LEVELS[s.niveau], s.jahre !== undefined && `${s.jahre} ${s.jahre === 1 ? "Jahr" : "Jahre"} Erfahrung`, s.software].filter(Boolean).join(" · ")}</p>
          <ul className="mt-2 flex flex-col gap-1 text-[13px]">
            {serviceByKey(s.key).prices.filter((p) => s.preise[p.key] !== undefined).map((p) => (
              <li key={p.key} className="flex justify-between gap-3"><span>{p.label}</span><span className="whitespace-nowrap font-semibold tabular-nums"><Money>{price(s.preise[p.key])}</Money></span></li>
            ))}
            {s.eigene.map((e, i) => (
              <li key={i} className="flex justify-between gap-3"><span className="break-words">{[e.text, e.einheit].filter(Boolean).join(", ")}</span><span className="whitespace-nowrap font-semibold tabular-nums"><Money>{price(e.preis)}</Money></span></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// Profil und Preise auf der Lieferantenseite
export async function NetworkCard({ company }: { company: { id: number; name: string; rating: number | null; tags: string | null } }) {
  const { history, request, member, changes, deletable } = await networkCard(company.id);
  const current = history[0] ?? null;
  const d = current?.data ?? null;
  const state = request && requestState(request);
  const km = d && distanceKm(d.plz, d.land);
  const requestText =
    request &&
    {
      offen: request.sentAt ? `Angefragt am ${iso(request.sentAt)}, Link gilt bis ${dateDe(request.expiresOn)}${request.remindedAt ? `, erinnert am ${iso(request.remindedAt)}` : ""}` : `Link erstellt, noch nicht verschickt (gilt bis ${dateDe(request.expiresOn)})`,
      abgelaufen: `Link am ${dateDe(request.expiresOn)} ohne Antwort abgelaufen`,
      gesperrt: request.submittedAt ? null : "Link gesperrt",
      ausgefuellt: request.expiresOn >= todayIso() ? `Ausgefüllt, bis ${dateDe(request.expiresOn)} noch änderbar` : null,
    }[state!];

  return (
    <Card
      id="netzwerk"
      title="Profil und Preise"
      aside={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {member?.deletionRequestedAt ? <Badge tone="danger">Löschung beantragt</Badge> : member?.archivedAt ? <Badge>archiviert</Badge> : null}
          {d && taxMissing(d) && <Badge tone="danger">Steuernummer fehlt</Badge>}
          <StarPicker companyId={company.id} value={company.rating} />
        </div>
      }
    >
      <div className="flex flex-col gap-4 border-t border-line-soft px-5 py-4">
        {changes.length > 0 && <ChangeList companyId={company.id} changes={changes} />}
        {!d && <p className="text-sm text-muted">Noch kein Profil. Schick einen persönlichen Link, dann trägt der Freelancer Leistungen und Preise selbst ein.</p>}
        {d && current && (
          <>
            <p className="text-xs text-muted">
              {current.requestId || current.consentAt ? (current.requestId ? "Eigene Angabe vom" : "Preise von dir geändert am") : "Von dir eingetragen am"} {iso(current.updatedAt)}
              {current.consentAt && ` · Einwilligung vom ${iso(current.consentAt)}`}
            </p>
            {d.ueber && <p className="whitespace-pre-line text-sm">{d.ueber}</p>}
            <Services data={d} companyId={company.id} />
            <Facts
              items={[
                ["Tagessatz umfasst", d.tagStunden && `${String(d.tagStunden).replace(".", ",")} Stunden`],
                ["Verhandelbar", yes(d.verhandelbar)],
                ["Fahrtkosten", d.kmSatz && `${price(d.kmSatz)} pro km`],
                ["Zu den Preisen", d.preisNotiz],
                ["Einsatzgebiet", [d.radius && RADIUS[d.radius], km !== null && km !== undefined && `${km} km Luftlinie von Aschaffenburg`].filter(Boolean).join(" · ")],
              ]}
            />
            {d.vorname && (
              <details className="rounded-xl border border-line px-4 py-3">
                <summary className="cursor-pointer text-sm font-semibold">Alle Angaben</summary>
                <div className="mt-3 flex flex-col gap-4">
                  <Facts
                    items={[
                      ["Name", [d.vorname, d.nachname].filter(Boolean).join(" ")],
                      ["Firma", d.firma],
                      ["E-Mail", d.email],
                      ["Handy", d.mobil],
                      ["Website", <Out key="w" href={d.website} />],
                      ...(d.instagram ? [["Instagram", <Out key="i" href={d.instagram} />] as [string, ReactNode]] : []),
                      ...(d.linkedin ? [["LinkedIn", <Out key="l" href={d.linkedin} />] as [string, ReactNode]] : []),
                      ["Sprachen", d.sprachen],
                      ["Equipment", d.equipment],
                      ["Vorlaufzeit", d.vorlauf],
                      ["Führerschein und Auto", yes(d.auto)],
                      ["Arbeitet unter deinem Namen", yes(d.whiteLabel)],
                      ["Betriebshaftpflicht", yes(d.haftpflicht)],
                      ["Drohnenführerschein", d.drohne],
                      ["Arbeitsweise mit Kunden", d.arbeitsweise],
                      ...(d.preisliste ? [["Öffentliche Preisliste", <Out key="p" href={d.preisliste} />] as [string, ReactNode]] : []),
                    ]}
                  />
                  {!!d.referenzen?.length && (
                    <div className="text-[13px]">
                      <h3 className="mb-1 font-semibold">Referenzen</h3>
                      <ul className="flex flex-col gap-1.5">{d.referenzen.map((r, i) => <li key={i}><Out href={r.url} />{r.anteil && <span className="block text-muted">Anteil: {r.anteil}</span>}</li>)}</ul>
                    </div>
                  )}
                  <div>
                    <h3 className="mb-1 text-[13px] font-semibold">Rechnung</h3>
                    <Facts
                      items={[
                        ["Selbstständig", d.selbststaendig && EMPLOYMENT[d.selbststaendig]],
                        ["Rechnungsname", d.rechnungName],
                        ["Anschrift", [d.strasse, [d.plz, d.ort].filter(Boolean).join(" "), d.land && COUNTRIES[d.land]].filter(Boolean).join(", ")],
                        ["Kleinunternehmer", yes(d.kleinunternehmer)],
                        ["Steuernummer", d.steuernummer],
                        ["USt-IdNr.", d.ustId ?? (d.steuerSpaeter && !d.steuernummer ? "wird vor dem ersten Auftrag nachgereicht" : null)],
                      ]}
                    />
                  </div>
                </div>
              </details>
            )}
            {history.length > 1 && (
              <details className="rounded-xl border border-line px-4 py-3">
                <summary className="cursor-pointer text-sm font-semibold">Frühere Preise ({history.length - 1})</summary>
                {history.slice(1).map((h) => (
                  <div key={h.id} className="mt-3 text-[13px]">
                    <p className="font-semibold">{iso(h.updatedAt)}</p>
                    <ul>{ratesOf(h.data).map((r, i) => <li key={i} className="flex justify-between gap-3 text-muted"><span>{r.label}</span><span className="tabular-nums"><Money>{price(r.price)}</Money></span></li>)}</ul>
                  </div>
                ))}
              </details>
            )}
          </>
        )}
        {requestText && <p className="text-[13px] text-muted">{requestText}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {member?.unseen && <SeenButton companyId={company.id} />}
          <RequestButton
            companyId={company.id}
            name={company.name}
            primary={!d && state !== "offen"}
            label={request?.sentAt && (state === "offen" || state === "abgelaufen") ? "Erinnern" : d?.vorname ? "Preise neu abfragen" : "Profil anfragen"}
          />
          {state === "offen" && <RequestTools requestId={request!.id} />}
          <ManualRates key={current?.id ?? 0} companyId={company.id} data={d} options={await serviceTagOptions()} tags={splitTags(company.tags)} />
          {member && d && <ProfileTools companyId={company.id} name={company.name} archived={!!member.archivedAt} deletable={deletable} requested={!!member.deletionRequestedAt} />}
        </div>
      </div>
    </Card>
  );
}

