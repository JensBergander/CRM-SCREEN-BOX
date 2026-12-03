import "server-only";
import { and, asc, eq, gte, inArray, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { companies, deals, productionDays } from "@/db/schema";
import { addDaysIso, todayIso } from "./format";

export type ScheduleRow = {
  dealId: number;
  // „nachbearbeitung“: die Tage sind Arbeitszeiten im Homeoffice, keine Produktion
  art: "produktion" | "nachbearbeitung";
  title: string;
  company: string;
  stage: string;
  location: string | null;
  hasMap: boolean;
  days: { day: string; startTime: string; endTime: string }[];
  postStart: string | null;
  postEnd: string | null;
  // in Bearbeitung, aber das Ende ist vorbei oder fehlt: geschätzt bis morgen, bis du sagst, wie lange es noch dauert
  overrun: { from: string; to: string } | null;
};

// Projekte mit Produktion oder Postproduktion im Zeitraum (ohne verlorene)
export async function scheduleBetween(from: string, to: string): Promise<ScheduleRow[]> {
  const dayRows = await db
    .select({ dealId: productionDays.dealId })
    .from(productionDays)
    .where(and(gte(productionDays.day, from), lte(productionDays.day, to)));
  const postRows = await db
    .select({ id: deals.id })
    .from(deals)
    .where(or(and(lte(deals.postStart, to), gte(deals.postEnd, from)), eq(deals.stage, "bearbeitung")));
  const ids = [...new Set([...dayRows.map((r) => r.dealId), ...postRows.map((r) => r.id)])];
  if (!ids.length) return [];

  const [rows, days] = await Promise.all([
    db
      .select({ id: deals.id, art: deals.art, title: deals.title, stage: deals.stage, location: deals.location, lat: deals.locationLat, postStart: deals.postStart, postEnd: deals.postEnd, company: companies.name })
      .from(deals)
      .innerJoin(companies, eq(companies.id, deals.companyId))
      .where(and(inArray(deals.id, ids), ne(deals.stage, "verloren"))),
    db.select().from(productionDays).where(inArray(productionDays.dealId, ids)).orderBy(asc(productionDays.day), asc(productionDays.startTime)),
  ]);
  const today = todayIso();
  const tomorrow = addDaysIso(today, 1);
  const overrunOf = (r: (typeof rows)[number], shootDays: string[]) => {
    if (r.stage !== "bearbeitung" || (r.postEnd && r.postEnd >= today)) return null;
    const lastShoot = shootDays.at(-1);
    const start = r.postEnd ? addDaysIso(r.postEnd, 1) : r.postStart ?? (lastShoot && lastShoot < today ? addDaysIso(lastShoot, 1) : today);
    return { from: start, to: tomorrow };
  };
  return rows
    .map((r) => ({
      overrun: overrunOf(r, days.filter((d) => d.dealId === r.id).map((d) => d.day)),
      dealId: r.id,
      art: r.art,
      title: r.title,
      company: r.company,
      stage: r.stage,
      location: r.location,
      hasMap: r.lat !== null,
      days: days.filter((d) => d.dealId === r.id).map((d) => ({ day: d.day, startTime: d.startTime, endTime: d.endTime })),
      postStart: r.postStart,
      postEnd: r.postEnd,
    }))
    // nur Projekte, die im Zeitraum etwas zeigen (Bearbeitungs-Projekte kommen sonst als leere Zeile mit)
    .filter(
      (r) =>
        r.days.some((d) => d.day >= from && d.day <= to) ||
        (r.postStart && r.postEnd && r.postStart <= to && r.postEnd >= from) ||
        (r.overrun && r.overrun.from <= to && r.overrun.to >= from),
    )
    .sort((a, b) => (a.days[0]?.day ?? a.postStart ?? "").localeCompare(b.days[0]?.day ?? b.postStart ?? ""));
}

// Nächste Produktionstage für die Startseite
export async function upcomingProductionDays(from: string, to: string) {
  return db
    .select({
      day: productionDays.day,
      startTime: productionDays.startTime,
      endTime: productionDays.endTime,
      dealId: deals.id,
      art: deals.art,
      title: deals.title,
      stage: deals.stage,
      location: deals.location,
      hasMap: sql<number>`${deals.locationLat} IS NOT NULL`,
      company: companies.name,
    })
    .from(productionDays)
    .innerJoin(deals, eq(deals.id, productionDays.dealId))
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .where(and(gte(productionDays.day, from), lte(productionDays.day, to), or(ne(deals.stage, "verloren"))))
    .orderBy(asc(productionDays.day), asc(productionDays.startTime));
}
