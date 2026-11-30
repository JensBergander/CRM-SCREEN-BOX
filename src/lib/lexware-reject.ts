import "server-only";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { companies, dealPayerId, deals, lexwareVouchers, tasks } from "@/db/schema";
import { todayIso } from "./format";

// Im CRM abgelehnt, Angebot in Lexware noch offen → Aufgabe „In Lexware ablehnen“ (Nutzer 30.11.2026).
// Die Lexware-API kann den Status eines Angebots nicht ändern, das geht nur von Hand in Lexware.
// Die Aufgabe erledigt sich selbst, sobald der Abgleich das Angebot nicht mehr als offen sieht
// oder der Vorgang nicht mehr verloren ist. Von Hand abgehakt wird sie nicht neu angelegt.
// dealIds: nur diese Vorgänge prüfen (Phasenwechsel), sonst alle (Lexware-Abgleich)
export async function refreshLexwareRejectTasks(dealIds?: number[]): Promise<string[]> {
  const log: string[] = [];
  const lost = await db
    .select({ id: deals.id, title: deals.title, companyId: deals.companyId, offerNumber: deals.offerNumber, voucherId: lexwareVouchers.id, status: lexwareVouchers.status })
    .from(deals)
    .innerJoin(companies, eq(companies.id, dealPayerId))
    .innerJoin(lexwareVouchers, and(eq(lexwareVouchers.number, deals.offerNumber), eq(lexwareVouchers.contactId, companies.lexwareId), eq(lexwareVouchers.type, "quotation")))
    .where(and(eq(deals.stage, "verloren"), isNotNull(deals.offerNumber), dealIds ? inArray(deals.id, dealIds) : undefined));
  // „overdue“: Bindefrist abgelaufen, in Lexware aber weder angenommen noch abgelehnt
  const stillOpen = lost.filter((d) => d.status === "open" || d.status === "overdue");

  const existing = await db
    .select({ id: tasks.id, dealId: tasks.dealId, doneAt: tasks.doneAt })
    .from(tasks)
    .where(and(eq(tasks.kind, "lexware_ablehnen"), dealIds ? inArray(tasks.dealId, dealIds) : undefined));
  const hasTask = new Set(existing.map((t) => t.dealId));

  for (const d of stillOpen) {
    if (hasTask.has(d.id)) continue;
    await db.insert(tasks).values({
      title: `In Lexware ablehnen: Angebot ${d.offerNumber} · ${d.title}`,
      details: `Der Vorgang ist im CRM abgelehnt, das Angebot in Lexware aber noch offen. Die Lexware-Schnittstelle kann Angebote nicht ablehnen, bitte dort von Hand auf „Abgelehnt“ setzen:\nhttps://app.lexware.de/permalink/quotations/view/${d.voucherId}`,
      dueDate: todayIso(),
      companyId: d.companyId,
      dealId: d.id,
      kind: "lexware_ablehnen",
    });
    log.push(`${d.title}: Aufgabe „In Lexware ablehnen“ (${d.offerNumber})`);
  }

  // offene Aufgaben schließen, deren Grund weggefallen ist
  const keep = new Set(stillOpen.map((d) => d.id));
  const done = existing.filter((t) => !t.doneAt && t.dealId && !keep.has(t.dealId)).map((t) => t.id);
  if (done.length) await db.update(tasks).set({ doneAt: new Date() }).where(and(inArray(tasks.id, done), isNull(tasks.doneAt)));
  return log;
}
