import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { companies, dealPayerId, deals, lexwareVouchers, tasks, type Stage } from "@/db/schema";
import { addDaysIso, todayIso } from "./format";

// Ohne Lexware-Fälligkeit und ohne Zahlungsziel an der Firma
export const DEFAULT_TERM_DAYS = 14;
// Zahlungsmoral: erst ab so vielen bezahlten Rechnungen aussagekräftig
const MIN_PAID = 2;
// Ab dieser Abweichung (Tage) schlägt das CRM vor, das Zahlungsziel anzupassen
const SUGGEST_AFTER = 5;

const DAY = 86_400_000;
// Kalendertag in Berlin (Lexware speichert Belegdaten als Mitternacht deutscher Zeit)
const berlinDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });
const iso = (d: Date | null | undefined) => (d ? berlinDay.format(d) : null);
const diffDays = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const later = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : a ?? b);

export type PaymentDue = {
  // erwartetes Zahlungsdatum: das spätere aus Lexware-Fälligkeit und Zahlungsziel der Firma
  expected: string;
  lexwareDue: string | null;
  // Rechnung sagt X Tage, die Firma zahlt üblich nach Y Tagen
  mismatch: { invoiceDays: number; termDays: number } | null;
};

export function paymentDue(input: {
  invoiceDate: Date | null;
  dueDate: Date | null;
  stageChangedAt: Date;
  termDays: number | null;
}): PaymentDue {
  const base = iso(input.invoiceDate) ?? iso(input.stageChangedAt)!;
  const lexwareDue = iso(input.dueDate);
  const termDue = input.termDays !== null ? addDaysIso(base, input.termDays) : null;
  const invoiceDays = lexwareDue ? diffDays(base, lexwareDue) : null;
  return {
    expected: later(lexwareDue, termDue) ?? addDaysIso(base, DEFAULT_TERM_DAYS),
    lexwareDue,
    mismatch:
      input.termDays !== null && invoiceDays !== null && invoiceDays !== input.termDays
        ? { invoiceDays, termDays: input.termDays }
        : null,
  };
}

export type DealPayment = PaymentDue & {
  // für die Vorschau: zahlt die Firma erfahrungsgemäß später als fällig, gilt ihr Schnitt
  forecast: string;
  // noch offen, netto: Nettobetrag der Rechnung anteilig zum offenen Betrag in Lexware, sonst der Betrag im Vorgang;
  // null = kein Betrag bekannt
  amount: number | null;
  companyId: number;
};

// Fälligkeit je Vorgang in „Rechnung gestellt“ (für Board, Vorgang und Vorschau)
export async function paymentDues(dealIds?: number[]): Promise<Map<number, DealPayment>> {
  const rows = await db
    .select({
      id: deals.id,
      // Firma, an die die Rechnung geht (bei „Rechnung an“ nicht der Endkunde)
      companyId: dealPayerId,
      stageChangedAt: deals.stageChangedAt,
      amountNet: deals.amountNet,
      termDays: companies.paymentTermDays,
      invoiceDate: lexwareVouchers.voucherDate,
      dueDate: lexwareVouchers.dueDate,
      open: lexwareVouchers.openAmount,
      total: lexwareVouchers.totalAmount,
      invoiceNet: lexwareVouchers.netAmount,
    })
    .from(deals)
    .innerJoin(companies, eq(companies.id, dealPayerId))
    .leftJoin(lexwareVouchers, and(eq(lexwareVouchers.number, deals.invoiceNumber), eq(lexwareVouchers.type, "invoice")))
    .where(and(eq(deals.stage, "rechnung"), dealIds ? inArray(deals.id, dealIds.length ? dealIds : [0]) : undefined));
  const morals = await paymentMorals(rows.map((r) => r.companyId));
  return new Map(
    rows.map((r) => {
      const due = paymentDue({ ...r, termDays: r.termDays ?? null });
      // Vorschau: zahlt die Firma erfahrungsgemäß später, gilt ihr Schnitt
      const moral = morals.get(r.companyId);
      const byMoral = moral && r.invoiceDate ? addDaysIso(iso(r.invoiceDate)!, moral.avgDays) : null;
      const row: DealPayment = {
        ...due,
        forecast: later(due.expected, byMoral)!,
        amount: openNet(r),
        companyId: r.companyId,
      };
      return [r.id, row] as const;
    }),
  );
}

// Offener Betrag netto: bei Teilzahlung anteilig (offen / brutto)
function openNet(r: { open: string | null; total: string | null; invoiceNet: string | null; amountNet: string | null }): number | null {
  const net = r.invoiceNet ?? r.amountNet;
  if (net === null) return null;
  if (r.open === null || r.total === null || Number(r.total) <= 0) return Number(net);
  return Math.round(Number(net) * (Number(r.open) / Number(r.total)) * 100) / 100;
}

export type PaymentMoral = { avgDays: number; count: number };

// Zahlungsmoral: Tage von der Rechnung bis zum Zahlungseingang laut Lexware. Solange der nicht geladen ist, zählt der Wechsel auf
// „Bezahlt“, aber nicht bei Vorgängen, die gleich als bezahlt angelegt wurden (Import aus Lexware).
export async function paymentMorals(companyIds: number[]): Promise<Map<number, PaymentMoral>> {
  const ids = [...new Set(companyIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .select({ companyId: dealPayerId, paidAt: deals.stageChangedAt, createdAt: deals.createdAt, invoiceDate: lexwareVouchers.voucherDate, received: lexwareVouchers.paidDate })
    .from(deals)
    .innerJoin(lexwareVouchers, and(eq(lexwareVouchers.number, deals.invoiceNumber), eq(lexwareVouchers.type, "invoice")))
    .where(and(eq(deals.stage, "bezahlt"), inArray(dealPayerId, ids)));
  const byCompany = new Map<number, number[]>();
  for (const r of rows) {
    if (!r.invoiceDate || (!r.received && r.paidAt.getTime() - r.createdAt.getTime() < DAY)) continue;
    const days = diffDays(iso(r.invoiceDate)!, iso(r.received ?? r.paidAt)!);
    if (days < 0 || days > 365) continue;
    byCompany.set(r.companyId, [...(byCompany.get(r.companyId) ?? []), days]);
  }
  const result = new Map<number, PaymentMoral>();
  for (const [id, list] of byCompany) {
    if (list.length >= MIN_PAID) result.set(id, { avgDays: Math.round(list.reduce((s, d) => s + d, 0) / list.length), count: list.length });
  }
  return result;
}

// Vorschlag „Zahlungsziel anpassen?“, wenn die Firma deutlich anders zahlt als eingetragen
export function termSuggestion(moral: PaymentMoral | undefined, termDays: number | null): number | null {
  if (!moral) return null;
  return Math.abs(moral.avgDays - (termDays ?? DEFAULT_TERM_DAYS)) >= SUGGEST_AFTER ? moral.avgDays : null;
}

// „Zahlung prüfen“ erscheint erst am Tag nach der erwarteten Zahlung und nur, solange in Lexware nichts gebucht ist
// (Bezahlt schließt die Aufgabe). Wird die Frist nach hinten verschoben, verschwindet sie bis dahin wieder.
// Von Hand verschobene Aufgaben bleiben, wie sie sind; eine abgehakte kommt in derselben Rechnungsphase nicht wieder.
export async function refreshPaymentTasks(dealIds?: number[]): Promise<number> {
  const dues = await paymentDues(dealIds);
  if (!dues.size) return 0;
  const ids = [...dues.keys()];
  const today = todayIso();
  const info = new Map(
    (await db.select({ id: deals.id, title: deals.title, companyId: deals.companyId, since: deals.stageChangedAt }).from(deals).where(inArray(deals.id, ids))).map(
      (d) => [d.id, d],
    ),
  );
  const existing = await db
    .select({ id: tasks.id, dealId: tasks.dealId, dueDate: tasks.dueDate, doneAt: tasks.doneAt, manualDue: tasks.manualDue, createdAt: tasks.createdAt })
    .from(tasks)
    .where(and(eq(tasks.kind, "zahlung"), inArray(tasks.dealId, ids)));
  let changed = 0;
  for (const [dealId, due] of dues) {
    const deal = info.get(dealId);
    if (!deal) continue;
    const showFrom = addDaysIso(due.expected, 1);
    // nur Aufgaben aus der aktuellen Rechnungsphase (eine Minute Spielraum zum Phasenwechsel)
    const mine = existing.filter((t) => t.dealId === dealId && t.createdAt.getTime() >= deal.since.getTime() - 60_000);
    const open = mine.find((t) => !t.doneAt);
    if (open) {
      if (open.manualDue) continue;
      if (today < showFrom) {
        await db.delete(tasks).where(eq(tasks.id, open.id));
        changed++;
      } else if (open.dueDate !== showFrom) {
        await db.update(tasks).set({ dueDate: showFrom }).where(eq(tasks.id, open.id));
        changed++;
      }
    } else if (!mine.length && today >= showFrom) {
      await db.insert(tasks).values({ title: `Zahlung prüfen: ${deal.title}`.slice(0, 255), dueDate: showFrom, companyId: deal.companyId, dealId, kind: "zahlung" });
      changed++;
    }
  }
  return changed;
}

type Bucket = { sum: number; count: number; missing: number };
const bucket = (): Bucket => ({ sum: 0, count: 0, missing: 0 });
const add = (b: Bucket, amount: number | null) => {
  b.count++;
  if (amount === null) b.missing++;
  else b.sum += amount;
};

// Laufende Vorgänge ohne Rechnung, die noch Geld bringen (netto aus dem Vorgang)
const PIPELINE: Stage[] = ["erledigt", "bearbeitung", "beauftragt"];

// Geldeingang, alles netto: offene Rechnungen nach Woche (ab Montag, Überfälliges und Späteres extra),
// darunter Erledigt / In Bearbeitung / Beauftragt und die Summe von allem
export async function incomingForecast(weeks = 4) {
  const today = todayIso();
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
  const monday = addDaysIso(today, 1 - wd);
  const dues = await paymentDues();
  const buckets = Array.from({ length: weeks }, (_, i) => ({ from: addDaysIso(monday, i * 7), to: addDaysIso(monday, i * 7 + 6), ...bucket() }));
  const overdue = bucket();
  const later = bucket();
  for (const d of dues.values()) {
    const when = d.forecast;
    add(when < today ? overdue : buckets.find((b) => when >= b.from && when <= b.to) ?? later, d.amount);
  }
  const invoices = bucket();
  for (const b of [overdue, ...buckets, later]) {
    invoices.sum += b.sum;
    invoices.count += b.count;
    invoices.missing += b.missing;
  }

  const running = await db.select({ stage: deals.stage, amountNet: deals.amountNet }).from(deals).where(inArray(deals.stage, PIPELINE));
  const stages = PIPELINE.map((stage) => {
    const b = bucket();
    for (const r of running.filter((r) => r.stage === stage)) add(b, r.amountNet === null ? null : Number(r.amountNet));
    return { stage, ...b };
  });
  const total = bucket();
  for (const b of [invoices, ...stages]) {
    total.sum += b.sum;
    total.count += b.count;
    total.missing += b.missing;
  }
  return { overdue, weeks: buckets, later, invoices, stages, total };
}
