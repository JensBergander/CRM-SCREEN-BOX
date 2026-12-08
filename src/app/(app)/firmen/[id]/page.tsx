import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronDown, Plus } from "lucide-react";
import { dateDe, euro, todayIso } from "@/lib/format";
import { LOST_REASON_LABEL, STAGE_DOT, STAGE_LABEL } from "@/lib/labels";
import { KIND_LABEL, KIND_TONE, TONE_SOFT } from "@/lib/tones";
import { MIN_OFFERS, ratingFor } from "@/lib/rating";
import { AssessmentCard } from "@/components/rating";
import { InlineTitle } from "@/components/inline-title";
import { renameCompanyAction, setPaymentTermAction } from "../../actions";
import { paymentMorals, termSuggestion } from "@/lib/payments";
import { companyOptions, mailSenders, pickPeople, callContexts, companyCall, companyName, dealsWonBy, personCall, peopleOfActivities, phoneNumbers, getCompany, projectsOfSupplier } from "@/lib/queries";
import { serviceTagOptions } from "@/lib/service-tags";
import { ContactActions } from "@/components/contact-actions";
import { fullName } from "@/lib/people";
import { ActivityForm, ContactForm, EditCompanyForm, TaskForm } from "@/components/forms";
import { TaskList } from "@/components/task-list";
import { Timeline } from "@/components/timeline";
import { Badge, btnAccent, btnSecondary, Card, Empty, LexwareBadge, Money, Row } from "@/components/ui";
import { LexwareActions } from "@/components/lexware-actions";
import { OlderMails } from "@/components/older-mails";
import { BackButton } from "@/components/back-button";
import { NetworkCard } from "@/components/network-card";
import { MergeCompany } from "@/components/merge-company";
import { mergeCandidates } from "@/lib/merge";
import { nextAppointment } from "@/lib/appointments";
import { whenDe } from "@/lib/format";

export default async function CompanyPage({ params }: PageProps<"/firmen/[id]">) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const data = await getCompany(Number(id));
  if (!data) notFound();
  const { company, stats } = data;
  const call = (await callContexts([company.id])).get(company.id)!;
  const assessment = await ratingFor(company.id);
  const won = company.kind === "wettbewerber" ? await dealsWonBy(company.id) : [];
  const supplier = company.kind === "lieferant";
  const supplied = supplier ? await projectsOfSupplier(company.id) : [];
  const suppliedCost = supplied.reduce((s, p) => s + Number(p.costNet ?? 0), 0);
  const competitorNames = new Map(
    await Promise.all(
      [...new Set(data.deals.map((d) => d.competitorId).filter((x): x is number => !!x))].map(async (cid) => [cid, (await companyName(cid)) ?? ""] as const),
    ),
  );

  // Zahlungsmoral aus bezahlten Rechnungen; weicht sie deutlich vom Zahlungsziel ab, Vorschlag zum Anpassen
  const moral = company.kind === "kunde" ? (await paymentMorals([company.id])).get(company.id) : undefined;
  const suggestTerm = termSuggestion(moral, company.paymentTermDays);
  const termText = company.paymentTermDays !== null ? `Zahlungsziel ${company.paymentTermDays} Tage` : "kein Zahlungsziel eingetragen";

  const lastContact = { label: "Letzter Kontakt", value: stats.lastContact ? dateDe(new Date(stats.lastContact).toISOString()) : "–" };
  // aus dem Outlook-Kalender: vor einem Call alles auf einer Seite
  const upcoming = await nextAppointment({ companyId: company.id });
  const nextMeeting = upcoming ? [{ label: "Nächster Termin", value: whenDe(upcoming.startAt, upcoming.allDay), hint: upcoming.subject }] : [];
  const kpis: { label: string; value: ReactNode; hint?: string }[] = supplier
    ? [{ label: "Projekte", value: String(supplied.length) }, { label: "Kosten in Projekten", value: <Money>{euro(suppliedCost)}</Money> }, lastContact, ...nextMeeting]
    : [
        { label: "Umsatz (Lexware)", value: <Money>{euro(assessment?.facts.revenue ?? 0)}</Money> },
        { label: "Vorgänge im CRM", value: String(stats.requests) },
        lastContact,
        ...nextMeeting,
        {
          label: "Zahlt im Schnitt nach",
          value: moral ? `${moral.avgDays} Tagen` : "–",
          hint: moral ? `${moral.count} bezahlte Rechnungen · ${termText}` : `noch zu wenig bezahlte Rechnungen · ${termText}`,
        },
      ];
  const tagLink = supplier ? { href: "/lieferanten", param: "kategorie" } : null;

  const list = { kunde: ["/firmen", "Firmen"], lieferant: ["/lieferanten", "Lieferanten"], wettbewerber: ["/wettbewerber", "Wettbewerber"] }[company.kind];
  return (
    <div className="flex flex-col gap-6">
      <BackButton fallback={list[0]} label={list[1]} />
      <header className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-[1_1_320px]">
          <p className="text-[13px] text-muted">
            {[
              company.city,
              company.folderName && `Ordner ${company.folderName}`,
            ]
              .filter(Boolean)
              .join(" · ") || "Firma"}
          </p>
          <div className="mt-1">
            {company.lexwareId ? (
              <h1 className="text-[28px] font-bold tracking-tight">{company.name}</h1>
            ) : (
              <InlineTitle value={company.name} label="Firmenname" onSave={renameCompanyAction.bind(null, company.id)} />
            )}
          </div>
          {(company.kind !== "kunde" || company.lexwareId) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <LexwareBadge company={company} />
              {company.lexwareArchived && <span className="text-[11px] font-semibold text-muted">in Lexware archiviert</span>}
              {company.kind !== "kunde" && <Link href={tagLink?.href ?? "/wettbewerber"} className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${TONE_SOFT[KIND_TONE[company.kind]]}`}>{KIND_LABEL[company.kind]}</Link>}
              {tagLink && (company.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean).map((t) => (
                <Link key={t} href={`${tagLink.href}?${tagLink.param}=${encodeURIComponent(t)}`} className="rounded-md bg-line-soft px-2 py-0.5 text-[11px] font-semibold">{t}</Link>
              ))}
            </div>
          )}
        </div>
        <LexwareActions
          company={{ id: company.id, name: company.name, kind: company.kind, lexwareId: company.lexwareId }}
          personGuess={data.contacts.length === 1 && [data.contacts[0].firstName, data.contacts[0].lastName].filter(Boolean).join(" ") === company.name}
        />
        <ContactActions call={companyCall(call)} />
        {!supplier && (
          <>
            <Link href={`/vorgaenge/neu?firma=${company.id}`} title="Anfrage oder Angebot erfassen" className={btnSecondary}>Neuer Vorgang</Link>
            <Link href={`/vorgaenge/neu?schnell=1&firma=${company.id}`} title="Startet direkt als „Beauftragt“, ohne Angebot" className={btnAccent}>
              <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
              Neuer Auftrag
            </Link>
          </>
        )}
      </header>

      <section aria-label="Kennzahlen" className="grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(180px,1fr))]">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-2xl bg-surface p-4">
            <p className="text-xs text-muted">{k.label}</p>
            <p className="mt-1 text-xl font-bold tracking-tight">{k.value}</p>
            {k.hint && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{k.hint}</p>}
          </div>
        ))}
      </section>

      {suggestTerm !== null && (
        <form action={setPaymentTermAction.bind(null, company.id, suggestTerm)} className="flex flex-wrap items-center gap-3 rounded-2xl bg-info-soft px-5 py-3 text-sm text-info-ink">
          <span className="flex-1">
            {company.name} zahlt im Schnitt nach {moral!.avgDays} Tagen, eingetragen {company.paymentTermDays !== null ? `sind ${company.paymentTermDays}` : "ist nichts (es gelten 14)"}.
            Zahlungsziel auf {suggestTerm} Tage setzen? Die Fälligkeit aus Lexware bleibt maßgeblich.
          </span>
          <button type="submit" className={btnSecondary}>Auf {suggestTerm} Tage setzen</button>
        </form>
      )}

      <details className="group rounded-2xl bg-surface">
        <summary className="flex cursor-pointer list-none items-center gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden">
          <span className="text-base font-semibold">Stammdaten</span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted">
            {[
              [company.street, [company.zip, company.city].filter(Boolean).join(" ")].filter(Boolean).join(", "),
              company.phone,
              company.website,
              company.emailDomain && `@${company.emailDomain}`,
              company.folderName && `Ordner ${company.folderName}`,
            ]
              .filter(Boolean)
              .join(" · ") || "noch keine Angaben"}
          </span>
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-muted">
            <span className="group-open:hidden">Öffnen</span>
            <span className="hidden group-open:inline">Schließen</span>
            <ChevronDown size={18} className="transition-transform group-open:rotate-180" aria-hidden="true" />
          </span>
        </summary>
        <div className="border-t border-line-soft pt-2">
          <EditCompanyForm key={company.name} company={company} tagOptions={await serviceTagOptions()} />
          <MergeCompany company={{ id: company.id, name: company.name.trim(), lexwareId: company.lexwareId }} candidates={await mergeCandidates(company.id)} />
        </div>
      </details>

      {supplier && <NetworkCard company={company} />}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card title="Zeitleiste" aside={<OlderMails companyId={company.id} />}>
          {/* Lieferanten: Notizen nur zur Firma; Mails ordnest du über die Zeitleiste einem Kundenprojekt zu */}
          <ActivityForm companyId={company.id} dealId={null} title={company.name} projects={supplier ? [] : data.projects.filter((p) => p.active)} numbers={await phoneNumbers(company.id)} people={pickPeople(data.contacts.filter((c) => !c.endedAt))} />
          <Timeline items={data.timeline} peopleFor={{ [company.id]: pickPeople(data.contacts.filter((c) => !c.endedAt)) }} peopleOf={await peopleOfActivities(data.timeline.map((a) => a.id))} emails={data.emails} senders={data.senders} searchable projects={data.projects} projectFilter today={todayIso()} mailContacts={{ companyId: company.id, companies: await companyOptions(), tagOptions: await serviceTagOptions(), known: await mailSenders(data.emails) }} />
        </Card>

        <div className="flex flex-col gap-5">
          {company.kind === "wettbewerber" ? (
            <Card title="Hat gewonnen bei">
              {won.length === 0 && <Empty>Noch bei keinem verlorenen Vorgang eingetragen.</Empty>}
              {won.map((d) => (
                <Row key={d.id} href={`/vorgaenge/${d.id}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{d.companyName}</p>
                    <p className="truncate text-xs text-muted">{d.title}{d.lostReason && ` · ${LOST_REASON_LABEL[d.lostReason]}`}</p>
                  </div>
                  <span className="text-[13px] tabular-nums"><Money>{euro(d.amountNet)}</Money></span>
                </Row>
              ))}
            </Card>
          ) : supplier ? (
            <Card title="Projekte" aside={supplied.length > 0 && <span className="text-[13px] font-semibold tabular-nums"><Money>{euro(suppliedCost)}</Money></span>}>
              {supplied.length === 0 && <Empty>Noch bei keinem Projekt eingetragen. Im Vorgang unter „Lieferanten“ hinzufügen oder eine Mail einem Projekt zuordnen.</Empty>}
              {supplied.map((p) => (
                <Row key={p.dealId} href={`/vorgaenge/${p.dealId}`}>
                  <span className={`h-2 w-2 shrink-0 rounded-full ${STAGE_DOT[p.stage]}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{p.customer} · {p.title}</p>
                    <p className="truncate text-xs text-muted">{p.note || STAGE_LABEL[p.stage]}</p>
                  </div>
                  <span className="text-[13px] tabular-nums"><Money>{p.costNet !== null ? euro(p.costNet) : "–"}</Money></span>
                </Row>
              ))}
            </Card>
          ) : (
            assessment && (
              <AssessmentCard
                data={{
                  companyId: company.id,
                  ...assessment.rating,
                  ...assessment.facts,
                  lastOrder: assessment.facts.lastOrder ? dateDe(assessment.facts.lastOrder.toISOString()) : null,
                  minOffers: MIN_OFFERS,
                }}
              />
            )
          )}
          {!supplier && <Card title="Vorgänge">
            {data.deals.length === 0 && <Empty>Noch keine Vorgänge.</Empty>}
            {data.deals.map((d) => (
              <Row key={d.id} href={`/vorgaenge/${d.id}`}>
                <span className={`h-2 w-2 shrink-0 rounded-full ${STAGE_DOT[d.stage]}`} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{d.title}</p>
                  <p className="text-xs text-muted">{STAGE_LABEL[d.stage]}</p>
                  {d.stage === "verloren" && (
                    <p className="mt-1 text-xs text-danger-ink">
                      {[d.lostReason && LOST_REASON_LABEL[d.lostReason], d.competitorId && `an ${competitorNames.get(d.competitorId) ?? "Wettbewerber"}`]
                        .filter(Boolean)
                        .join(" · ")}
                      {d.lostNote && <span className="mt-0.5 block whitespace-pre-line text-ink">{d.lostNote}</span>}
                    </p>
                  )}
                </div>
                {d.compareOnly && <Badge tone="info">Vergleich?</Badge>}
                <span className="text-[13px] tabular-nums"><Money>{euro(d.amountNet)}</Money></span>
              </Row>
            ))}
          </Card>}

          <Card title="Kontakte">
            {data.contacts.length === 0 && <Empty>Noch keine Kontakte.</Empty>}
            {data.contacts.map((c) => {
              const name = fullName(c);
              return (
                <Row key={c.id}>
                  <div className={`min-w-0 flex-1 ${c.endedAt ? "opacity-60" : ""}`}>
                    <p className="text-sm font-semibold">
                      <Link href={`/kontakte/${c.personId}`} className="hover:underline">{name}</Link>
                      {c.endedAt && <span className="ml-2 text-[11px] font-semibold text-muted">früher</span>}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {[c.position, c.phone, c.mobile && `mobil ${c.mobile}`, c.email].filter(Boolean).join(" · ") || "–"}
                    </p>
                  </div>
                  {!c.endedAt && <ContactActions call={personCall(call, c)} />}
                </Row>
              );
            })}
            <ContactForm companyId={company.id} />
          </Card>

          <Card title="Offene Aufgaben">
            <TaskList tasks={data.tasks} today={todayIso()} empty="Keine offenen Aufgaben." />
            <TaskForm companyId={company.id} people={pickPeople(data.contacts.filter((c) => !c.endedAt))} />
          </Card>
        </div>
      </div>
    </div>
  );
}
