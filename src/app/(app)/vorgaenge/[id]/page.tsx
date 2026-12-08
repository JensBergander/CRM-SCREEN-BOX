import Link from "next/link";
import { notFound } from "next/navigation";
import { dateDe, euro, todayIso } from "@/lib/format";
import { LOST_REASON_LABEL, STAGE_LABEL } from "@/lib/labels";
import { FolderPlus } from "lucide-react";
import { folderLink } from "@/lib/folders";
import { companyName, companyOptions, competitorNames, phoneNumbers, peopleOfActivities, companyPeople, contactOptions, getDeal, supplierNames, suppliersForDeal, vouchersForDeal, callContexts, companyCall, personCall } from "@/lib/queries";
import { RatingHint } from "@/components/rating-hint";
import { InlineTitle } from "@/components/inline-title";
import { loadPlanningAction, renameDealAction } from "../../actions";
import { AutoPlanningDialog, PlanningForm } from "@/components/planning";
import { LexwareVouchers } from "@/components/lexware-vouchers";
import { QuotationDraft } from "@/components/quotation-draft";
import { ActivityForm, CompetitorForm, EditDealForm, StageControl, TaskForm } from "@/components/forms";
import { TaskList } from "@/components/task-list";
import { DealFollowUp } from "@/components/follow-ups";
import { Timeline } from "@/components/timeline";
import { ContactActions } from "@/components/contact-actions";
import { supplierRates } from "@/lib/network";
import { SupplierCard } from "@/components/suppliers";
import { Badge, btnSecondary, Card, LexwareBadge, Money } from "@/components/ui";
import { STAGE_TONE } from "@/lib/tones";
import { CONFIRMED, parseCandidates, WEBSITE_EVENTS_URL, websiteConfigured, websiteImageUrl } from "@/lib/website";
import { EventPhoto } from "@/components/event-photo";
import { BillingQuestion } from "@/components/billing-question";
import { BackButton } from "@/components/back-button";
import { fullName } from "@/lib/people";
import { WebsiteEventPanel } from "@/components/website-event";
import { PostQuestions } from "@/components/post-questions";
import { postQuestions } from "@/lib/post";
import { paymentDues } from "@/lib/payments";

export default async function DealPage({ params, searchParams }: PageProps<"/vorgaenge/[id]">) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const { planen } = await searchParams;
  const data = await getDeal(Number(id));
  if (!data) notFound();
  const { deal } = data;
  const vouchers = await vouchersForDeal(deal);
  // Beleg, aus dem der Betrag kommt (Rechnung vor Angebot); dann ist das Betragsfeld gesperrt
  const amountVoucher =
    vouchers.linked.find((v) => v.type === "invoice" && v.number === deal.invoiceNumber) ?? vouchers.linked.find((v) => v.type === "quotation" && v.number === deal.offerNumber);
  const amountFrom =
    deal.stage !== "verloren" && amountVoucher && amountVoucher.netAmount !== null ? `${amountVoucher.type === "invoice" ? "Rechnung" : "Angebot"} ${amountVoucher.number}` : null;
  const planning = await loadPlanningAction(deal.id);
  const [postOpen, payment] = await Promise.all([postQuestions(deal.id), deal.stage === "rechnung" ? paymentDues([deal.id]).then((m) => m.get(deal.id)) : undefined]);
  const competitors = await competitorNames();
  const competitor = deal.competitorId ? await companyName(deal.competitorId) : null;
  // „Rechnung an“: als Subunternehmer für eine andere Firma gearbeitet
  const [billingName, billingOptions] = await Promise.all([deal.billingCompanyId ? companyName(deal.billingCompanyId) : null, companyOptions(true)]);
  const folder = data.folderName ? await folderLink(deal, data.folderName) : null;
  const [suppliers, supplierOptions, staff, rates] = await Promise.all([suppliersForDeal(deal.id), supplierNames(), companyPeople(deal.companyId), supplierRates()]);
  // Ansprechpartner des Vorgangs ist bei Notizen und Aufgaben vorausgewählt
  const contactPerson = data.contact?.personId ? [data.contact.personId] : [];
  // Anrufen und Mailen direkt aus dem Kopf: Ansprechpartner des Vorgangs zuerst, sonst die Firma
  const callCtx = (await callContexts([deal.companyId])).get(deal.companyId);
  const callPerson = callCtx?.staff.find((p) => p.id === deal.contactId);
  const call = callCtx ? (callPerson ? personCall(callCtx, callPerson) : companyCall(callCtx)) : null;

  return (
    <div className="flex flex-col gap-6">
      <BackButton fallback="/vorgaenge" label="Vorgänge" />
      {planen === "1" && <AutoPlanningDialog dealId={deal.id} title={`${data.companyName} · ${deal.title}`} />}
      {!["verloren", "bezahlt"].includes(deal.stage) && <RatingHint companyId={deal.companyId} />}
      <header className="flex flex-col gap-2">
        <p className="text-[13px] text-muted">
          <Link href={`/firmen/${deal.companyId}`} className="font-semibold text-ink hover:underline">{data.companyName}</Link>{" "}
          <LexwareBadge company={data.lexware} />
          {deal.billingCompanyId && billingName && (
            <>
              {" "}· Rechnung an{" "}
              <Link href={`/firmen/${deal.billingCompanyId}`} className="font-semibold text-ink hover:underline">{billingName}</Link>
            </>
          )}
          {data.contact?.personId && (
            <>
              {" "}· mit{" "}
              <Link href={`/kontakte/${data.contact.personId}`} className="font-semibold text-ink hover:underline">{fullName(data.contact)}</Link>
            </>
          )}
          {deal.projectDate && <> · {dateDe(deal.projectDate)}</>}
          {deal.number && <span className="text-xs text-muted"> · Nr. {deal.number}</span>}
        </p>
        <InlineTitle
          value={deal.title}
          label="Projektname"
          onSave={renameDealAction.bind(null, deal.id)}
          extra={deal.websiteEventId && websiteConfigured() && <EventPhoto dealId={deal.id} image={deal.websiteImage && websiteImageUrl(deal.websiteImage)} />}
        />
        <div className="flex flex-wrap items-center gap-2">
          {/* Anruf aus dem Vorgang gehört zu diesem Vorgang, nicht zum zuletzt bewegten der Firma */}
          {call && <ContactActions call={{ ...call, projects: [{ id: deal.id, title: deal.title }, ...call.projects.filter((p) => p.id !== deal.id)] }} />}
          {/* Auf einen Blick: Anfrage/Angebot = noch offen (rot), ab Beauftragt = sicher (grün), Verloren grau */}
          <Badge tone={deal.stage === "verloren" ? STAGE_TONE.verloren : CONFIRMED.includes(deal.stage) ? "ok" : "danger"}>
            {STAGE_LABEL[deal.stage]}
          </Badge>
          <span className="text-sm font-semibold tabular-nums"><Money>{euro(deal.amountNet)}</Money></span>
          {deal.compareOnly && <Badge tone="info">Vermutlich Vergleichsangebot</Badge>}
          {deal.quick && <Badge>Schnellauftrag</Badge>}
          {deal.fromLexware && <Badge>aus Lexware</Badge>}
          {payment && (
            <span className={`text-sm ${payment.expected < todayIso() ? "font-semibold text-danger-ink" : "text-muted"}`}>
              {payment.expected < todayIso() ? "Zahlung überfällig seit" : "Zahlung erwartet bis"} {dateDe(payment.expected)}
              {payment.lexwareDue && payment.lexwareDue !== payment.expected && ` (laut Rechnung ${dateDe(payment.lexwareDue)})`}
            </span>
          )}
          {deal.stage === "verloren" && deal.lostReason && (
            <span className="text-sm text-muted">Grund: {LOST_REASON_LABEL[deal.lostReason]}{deal.lostNote && ` – ${deal.lostNote}`}</span>
          )}
        </div>
      </header>

      {payment?.mismatch && (
        <p className="rounded-2xl bg-info-soft px-5 py-3 text-sm text-info-ink">
          Auf der Rechnung stehen {payment.mismatch.invoiceDays} Tage Zahlungsziel, {data.companyName} zahlt üblich nach {payment.mismatch.termDays} Tagen.
          „Zahlung prüfen“ richtet sich nach dem späteren Datum. Ist die Rechnung falsch, bitte in Lexware korrigieren.
        </p>
      )}

      {vouchers.elsewhere.length > 0 && (
        <Card title="Rechnung an eine andere Firma?">
          <BillingQuestion dealId={deal.id} customer={data.companyName} items={vouchers.elsewhere} />
        </Card>
      )}

      {postOpen.length > 0 && (
        <Card title="Wie lange brauchst du noch?">
          <PostQuestions items={postOpen} today={todayIso()} withLink={false} />
        </Card>
      )}

      {deal.stage === "verloren" && (
        <Card className="flex flex-col gap-2 px-5 py-4">
          <CompetitorForm dealId={deal.id} current={competitor} competitors={competitors} />
          {competitor && deal.competitorId && (
            <Link href={`/firmen/${deal.competitorId}`} className="text-[13px] text-muted underline">Zur Seite von {competitor}</Link>
          )}
        </Card>
      )}

      <Card className="flex flex-wrap items-start justify-between gap-4 px-5 py-5">
        <StageControl deal={deal} competitors={competitors} />
        {folder ? (
          <div className="flex flex-col items-start gap-1">
            <a href={folder.href} className={btnSecondary}>
              <FolderPlus size={16} aria-hidden="true" />
              Projektordner anlegen
            </a>
            <span className="text-xs text-muted">{data.folderName}/{folder.project}</span>
          </div>
        ) : (
          <Link href={`/firmen/${deal.companyId}`} className="text-[13px] text-muted underline">
            Für Projektordner zuerst den Ordnernamen der Firma eintragen
          </Link>
        )}
        {deal.stage === "angebot" && <DealFollowUp dealId={deal.id} followUpDate={deal.followUpDate} today={todayIso()} />}
      </Card>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] items-start gap-5">
        <div className="flex flex-col gap-5">
          <Card title="Aufgaben">
            <TaskList tasks={data.tasks} today={todayIso()} empty="Keine Aufgaben zu diesem Vorgang." />
            <TaskForm companyId={deal.companyId} dealId={deal.id} people={staff} initialPeople={contactPerson} />
          </Card>
          <Card title="Verlauf">
            <ActivityForm companyId={deal.companyId} dealId={deal.id} title={`${data.companyName} · ${deal.title}`} numbers={await phoneNumbers(deal.companyId, deal.id)} people={staff} initialPeople={contactPerson} />
            <Timeline items={data.timeline} peopleFor={{ [deal.companyId]: staff }} peopleOf={await peopleOfActivities(data.timeline.map((a) => a.id))} emails={data.emails} senders={data.senders} searchable projects={data.projects} today={todayIso()} />
          </Card>
        </div>
        <div className="flex flex-col gap-5">
          {planning && deal.stage !== "verloren" && (
            <Card title="Termine">
              <div className="px-5 pb-5 pt-2">
                <PlanningForm key={JSON.stringify(planning)} dealId={deal.id} initial={planning} />
              </div>
              {websiteConfigured() && deal.art === "produktion" && (
                <WebsiteEventPanel
                  dealId={deal.id}
                  confirmed={CONFIRMED.includes(deal.stage)}
                  hasDays={planning.days.length > 0}
                  eventId={deal.websiteEventId}
                  isPublic={deal.websitePublic}
                  candidates={parseCandidates(deal.websiteCandidates)}
                  notice={deal.websiteNotice}
                  error={deal.websiteError}
                  adminUrl={WEBSITE_EVENTS_URL}
                />
              )}
            </Card>
          )}
          {deal.stage === "verloren" && deal.websiteNotice && (
            <Card title="Event auf der Website">
              <p className="px-5 pb-4 text-sm text-danger-ink">
                {deal.websiteNotice}{" "}
                <a href={WEBSITE_EVENTS_URL} target="_blank" rel="noreferrer" className="font-semibold underline">
                  Zur Website
                </a>
              </p>
            </Card>
          )}
          <Card title="Lieferanten">
            <SupplierCard dealId={deal.id} amountNet={deal.amountNet} rows={suppliers} options={supplierOptions} rates={rates} />
          </Card>
          <Card title="Lexware">
            <LexwareVouchers dealId={deal.id} linked={vouchers.linked} candidates={vouchers.candidates} questions={vouchers.questions} archived={vouchers.archived} hasLexware={vouchers.hasLexware} />
            {vouchers.hasLexware && !deal.offerNumber && ["anfrage", "angebot"].includes(deal.stage) && (
              <QuotationDraft dealId={deal.id} title={deal.title} amountNet={deal.amountNet} />
            )}
          </Card>
          <Card title="Details">
            <EditDealForm
              key={`${deal.title}-${deal.contactId}-${deal.billingCompanyId}`}
              deal={deal}
              amountFrom={amountFrom}
              contacts={await contactOptions(deal.companyId, deal.contactId)}
              companies={billingOptions.filter((c) => c.id !== deal.companyId)}
            />
          </Card>
        </div>
      </div>
    </div>
  );
}
