import "server-only";
import { and, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { activities, deals, tasks, type DealArt, type LostReason, type Stage } from "@/db/schema";
import { syncDealCalendar } from "./calendar";
import { addDaysIso, todayIso } from "./format";
import { LOST_REASON_LABEL, STAGE_LABEL } from "./labels";
import { refreshLexwareRejectTasks } from "./lexware-reject";
import { refreshPaymentTasks } from "./payments";
import { CONFIRMED, syncDealWebsite } from "./website";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Nächste freie Projektnummer im Format JJJJ-NNN
async function nextDealNumber(tx: Tx): Promise<string> {
  const year = todayIso().slice(0, 4);
  const [row] = await tx
    .select({ max: sql<string | null>`max(${deals.number})` })
    .from(deals)
    .where(like(deals.number, `${year}-%`))
    .for("update");
  const last = row?.max ? Number(row.max.slice(5)) : 0;
  return `${year}-${String(last + 1).padStart(3, "0")}`;
}

async function closeAutoTasks(tx: Tx, dealId: number, kinds: ("nachfassen" | "rechnung" | "zahlung" | "produktion")[]) {
  await tx
    .update(tasks)
    .set({ doneAt: new Date() })
    .where(and(eq(tasks.dealId, dealId), inArray(tasks.kind, kinds), isNull(tasks.doneAt)));
}

async function addAutoTask(
  tx: Tx,
  deal: { id: number; companyId: number; title: string },
  kind: "nachfassen" | "rechnung",
  dueInDays: number,
) {
  const titles = {
    nachfassen: "Nachfassen",
    rechnung: "Rechnung stellen",
  };
  await tx.insert(tasks).values({
    title: `${titles[kind]}: ${deal.title}`,
    dueDate: addDaysIso(todayIso(), dueInDays),
    companyId: deal.companyId,
    dealId: deal.id,
    kind,
  });
}

// Setzt die Folgen eines Phasenwechsels um: Nummer, automatische Aufgaben, Zeitleiste.
async function applyStageEffects(tx: Tx, dealId: number, to: Stage, from: Stage | null) {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId));

  if (!deal.number && ["beauftragt", "bearbeitung", "erledigt", "rechnung", "bezahlt"].includes(to)) {
    await tx.update(deals).set({ number: await nextDealNumber(tx) }).where(eq(deals.id, dealId));
  }

  if (to !== "angebot") await closeAutoTasks(tx, dealId, ["nachfassen"]);
  if (to === "angebot") await addAutoTask(tx, deal, "nachfassen", 10);
  if (to === "erledigt") await addAutoTask(tx, deal, "rechnung", 0);
  if (to === "rechnung" || to === "bezahlt") await closeAutoTasks(tx, dealId, ["rechnung"]);
  // „Zahlung prüfen“ entsteht erst am Tag nach der Frist (refreshPaymentTasks), nicht schon beim Rechnungsstellen
  // Produktion fertig: Nachfass-Aufgaben aus „Wie war es?“ zu Produktionsterminen entfallen
  if (["erledigt", "rechnung", "bezahlt", "verloren"].includes(to)) await closeAutoTasks(tx, dealId, ["produktion"]);
  if (to === "bezahlt" || to === "verloren") await closeAutoTasks(tx, dealId, ["rechnung", "zahlung"]);

  // Postproduktion fertig: tatsächliches Ende für die Schätzgenauigkeit festhalten
  if (from === "bearbeitung" && ["erledigt", "rechnung", "bezahlt"].includes(to) && !deal.postFinished) {
    await tx.update(deals).set({ postFinished: todayIso() }).where(eq(deals.id, dealId));
  }

  const text = from
    ? `${deal.title}: ${STAGE_LABEL[from]} → ${STAGE_LABEL[to]}`
    : `${deal.title}: angelegt als ${STAGE_LABEL[to]}`;
  await tx.insert(activities).values({
    companyId: deal.companyId,
    dealId,
    type: "phase",
    // Beim Verlieren Grund und Notiz mit in die Zeitleiste, damit sie bei der Firma sichtbar sind
    body: to === "verloren" && deal.lostReason
      ? `${text} (${LOST_REASON_LABEL[deal.lostReason]})${deal.lostNote ? `\nNotiz: ${deal.lostNote}` : ""}`
      : text,
  });
}

export type NewDeal = {
  companyId: number;
  art?: DealArt;
  postStart?: string | null;
  postEnd?: string | null;
  postEndPlanned?: string | null;
  contactId?: number | null;
  title: string;
  stage: Stage;
  amountNet?: string | null;
  projectDate?: string | null;
  compareOnly?: boolean;
  quick?: boolean;
  // Standard (Datenbank): einmalig, also keine Jahres-Erinnerung
  oneOff?: boolean;
  notes?: string | null;
};

export async function createDeal(input: NewDeal): Promise<number> {
  return db.transaction(async (tx) => {
    const [result] = await tx.insert(deals).values({ ...input, stageChangedAt: new Date() });
    await applyStageEffects(tx, result.insertId, input.stage, null);
    return result.insertId;
  });
}

// Nach dem ersten Drehtag bzw. ab Beginn der Postproduktion ist ein beauftragter Vorgang „In Bearbeitung“.
// Automatisch nur vorwärts; von Hand lässt sich jede Phase setzen.
export async function startWork(): Promise<number> {
  const today = todayIso();
  const due = await db
    .select({ id: deals.id })
    .from(deals)
    .where(
      and(
        eq(deals.stage, "beauftragt"),
        sql`(${deals.postStart} <= ${today} or exists (select 1 from production_days p where p.deal_id = ${deals.id} and p.day < ${today}))`,
      ),
    );
  for (const d of due) await changeStage(d.id, "bearbeitung");
  return due.length;
}

export async function changeStage(
  dealId: number,
  to: Stage,
  lost?: { reason: LostReason; note?: string | null },
) {
  if (to === "verloren" && !lost) throw new Error("Für „Verloren“ ist ein Grund Pflicht");
  let from: Stage | undefined;
  await db.transaction(async (tx) => {
    const [deal] = await tx.select({ stage: deals.stage }).from(deals).where(eq(deals.id, dealId)).for("update");
    if (!deal || deal.stage === to) return;
    from = deal.stage;
    await tx
      .update(deals)
      .set({
        stage: to,
        stageChangedAt: new Date(),
        followUpDate: null,
        lostReason: to === "verloren" ? lost!.reason : null,
        lostNote: to === "verloren" ? lost!.note ?? null : null,
      })
      .where(eq(deals.id, dealId));
    await applyStageEffects(tx, dealId, to, deal.stage);
  });
  if (!from) return;
  if (to === "rechnung") await refreshPaymentTasks([dealId]);
  // im CRM abgelehnt: Angebot in Lexware noch offen → Erinnerung, es dort abzulehnen (und umgekehrt wieder schließen)
  if (to === "verloren" || from === "verloren") await refreshLexwareRejectTasks([dealId]);
  // Kalender: „(unbestätigt)“ bis zur Beauftragung, gelöscht bei „Verloren“; Website-Event erst ab „Beauftragt“
  if (CONFIRMED.includes(from) !== CONFIRMED.includes(to) || from === "verloren" || to === "verloren") {
    await syncDealCalendar(dealId);
    await syncDealWebsite(dealId);
  }
}
