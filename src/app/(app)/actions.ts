"use server";

import { and, asc, desc, eq, inArray, isNotNull, isNull, like, ne, or, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { activities, activityPeople, appState, companies, COMPANY_KINDS, DEAL_ARTEN, type DealArt, contacts, people, dealSuppliers, taskPeople, deals, emails, LOST_REASONS, mailIgnore, productionDays, STAGES, tasks, whatsappMessages, type Email } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { sameTitle, suggestFolderName, tidyMailText, todayIso } from "@/lib/format";
import {
  createInLexware,
  dismissDuplicate,
  domainOf,
  linkCompanyToLexware,
  refreshCompanyFromLexware,
  searchLexwareContacts,
  syncLexwareContacts,
  type LexwareHit,
  type LexwareSyncResult,
} from "@/lib/lexware";
import { loadOlderMails, matchAddress, rematchOpenMails, syncMailboxes, type SyncResult } from "@/lib/mail";
import { graphSend, mailboxes, messageText } from "@/lib/graph";
import { deleteDealEvents, syncCompanyCalendars, syncDealCalendar, syncPersonCalendars } from "@/lib/calendar";
import { mergeCompanies, mergePeople } from "@/lib/merge";
import { saveDisplayName } from "@/lib/profile";
import { deleteDealWebsite, linkWebsiteEvent, ownWebsiteEvent, setWebsitePublic, syncDealWebsite, uploadWebsiteImage } from "@/lib/website";
import { parseSignature, type SignatureData } from "@/lib/signature";
import { sendDigest } from "@/lib/digest";
import { archiveVoucher, createDealFromVoucher, linkVoucher, pullAmounts, quickReconcile, reconcileDeals, resolveVoucherQuestions, syncVouchers } from "@/lib/lexware-sync";
import { createQuotationDraft } from "@/lib/lexware-draft";
import { cleanName, compatibleNames, createContact, fullName, likeWord, mergeNames, sameName, selectContacts } from "@/lib/people";
import { saveAutoReplySettings } from "@/lib/autoreply";
import { pickTags, saveServiceTagOptions } from "@/lib/service-tags";
import { changeStage, createDeal } from "@/lib/pipeline";
import { refreshPaymentTasks } from "@/lib/payments";
import { estimateAccuracy, extendPost } from "@/lib/post";
import { appointmentsStale, assignAppointment, reviewAppointment, syncAppointments } from "@/lib/appointments";
import { companyName, personTraces, projectsFor, type ProjectOption } from "@/lib/queries";
import { hintProps, ratingFor } from "@/lib/rating";
import { autocomplete, placeDetails, resolveAddress, type Place } from "@/lib/places";
import { describePaths, searchAll, type SearchHit, type SearchResult } from "@/lib/search";

export type FormState = { error?: string } | undefined;

const optionalText = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

const amount = optionalText.transform((v) => {
  if (!v) return null;
  const n = Number(v.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n.toFixed(2) : null;
});

function text(form: FormData, key: string) {
  const v = form.get(key);
  return typeof v === "string" ? v : null;
}

// Firma per ID oder per Name; ein unbekannter Name legt die Firma neu an
async function resolveCompany(form: FormData): Promise<number | null> {
  const id = Number(text(form, "companyId"));
  if (id) return id;
  const name = text(form, "companyName")?.trim();
  if (!name) return null;
  const [existing] = await db.select({ id: companies.id }).from(companies).where(eq(companies.name, name));
  if (existing) return existing.id;
  const kind = COMPANY_KINDS.find((k) => k === form.get("kind")) ?? "kunde";
  const [inserted] = await db.insert(companies).values({
    name,
    kind,
    tags: await pickTags(form.getAll("tags").map(String), kind),
    folderName: kind === "kunde" ? suggestFolderName(name) : null,
  });
  return inserted.insertId;
}


const dealSchema = z.object({
  title: z.string().trim().min(1, "Bitte beschreiben, worum es geht."),
  stage: z.enum(STAGES),
  amountNet: amount,
  projectDate: optionalText,
  notes: optionalText,
});

export async function createDealAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const parsed = dealSchema.safeParse({
    title: text(form, "title"),
    stage: text(form, "stage") ?? "anfrage",
    amountNet: text(form, "amountNet"),
    projectDate: text(form, "projectDate"),
    notes: text(form, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  // Art: Produktion vor Ort (ungefährer Termin) oder nur Nachbearbeitung (Start und Abgabe)
  const art: DealArt = form.get("art") === "nachbearbeitung" ? "nachbearbeitung" : "produktion";
  const isoOrNull = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const postStart = art === "nachbearbeitung" ? isoOrNull(text(form, "postStart")) : null;
  const postEnd = art === "nachbearbeitung" ? isoOrNull(text(form, "postEnd")) : null;
  if (postStart && postEnd && postEnd < postStart) return { error: "Die Abgabe liegt vor dem Start." };
  const companyId = await resolveCompany(form);
  if (!companyId) return { error: "Bitte eine Firma auswählen oder neu eingeben." };

  const quick = form.get("quick") === "1";
  const mailId = Number(text(form, "mailId")) || null;
  const [mail] = mailId ? await db.select().from(emails).where(eq(emails.id, mailId)) : [];
  const id = await createDeal({
    ...parsed.data,
    art,
    // Nur Nachbearbeitung: Zeitraum statt Produktionsdatum; das Projektdatum ist der Start
    ...(art === "nachbearbeitung" && { projectDate: postStart, postStart, postEnd, postEndPlanned: postEnd }),
    companyId,
    // „niemand Bestimmtes“ zählt; den Absender der Mail nur, wenn das Feld fehlt und er zur Firma gehört
    contactId: await dealContact(form, companyId, mail?.contactId ?? null),
    compareOnly: form.get("compareOnly") === "on",
    quick,
    // Schnellauftrag hat kein Häkchen: dann gilt der Standard „einmalig“
    ...(!quick && { oneOff: form.get("oneOff") === "on" }),
  });
  // Vorgang aus einer Mail oder Notiz: der Eintrag hängt danach am Vorgang
  if (mail) {
    await db.update(emails).set({ companyId, status: "zugeordnet" }).where(eq(emails.id, mail.id));
    await assignMailToDeal(mail.id, id);
  }
  const activityId = Number(text(form, "activityId")) || null;
  if (activityId) {
    await db.update(activities).set({ dealId: id }).where(and(eq(activities.id, activityId), eq(activities.companyId, companyId)));
  }
  // Schnellauftrag ist sofort beauftragt: gleich die Produktion planen
  redirect(quick ? `/vorgaenge/${id}?planen=1` : `/vorgaenge/${id}`);
}

export async function updateDealAction(dealId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const parsed = dealSchema.omit({ stage: true }).safeParse({
    title: text(form, "title"),
    amountNet: text(form, "amountNet"),
    projectDate: text(form, "projectDate"),
    notes: text(form, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const offerNumber = text(form, "offerNumber")?.trim() || null;
  const invoiceNumber = text(form, "invoiceNumber")?.trim() || null;
  const billingRaw = text(form, "billingCompanyId");
  const [current] = await db
    .select({
      companyId: deals.companyId,
      billingCompanyId: deals.billingCompanyId,
      contactId: deals.contactId,
      offerNumber: deals.offerNumber,
      invoiceNumber: deals.invoiceNumber,
      title: deals.title,
      notes: deals.notes,
    })
    .from(deals)
    .where(eq(deals.id, dealId));
  const contactId = current ? await contactFromForm(form, current.companyId, current.contactId) : undefined;
  const oneOff = form.get("oneOff") === "on";
  // „Rechnung an“: leer oder die eigene Firma = keine abweichende Rechnungsfirma; fehlt das Feld, bleibt es, wie es ist
  const billingCompanyId =
    billingRaw === null || !current ? current?.billingCompanyId ?? null : /^\d+$/.test(billingRaw) && Number(billingRaw) !== current.companyId ? Number(billingRaw) : null;
  await db
    .update(deals)
    .set({ ...parsed.data, offerNumber, invoiceNumber, oneOff, billingCompanyId, compareOnly: form.get("compareOnly") === "on", ...(contactId !== undefined && { contactId }) })
    .where(eq(deals.id, dealId));
  if (current) await afterNumbersChanged(dealId, current, { offerNumber, invoiceNumber, billingCompanyId });
  // Mit verknüpftem Beleg gilt der Betrag aus Lexware, egal was im Formular stand
  await pullAmounts(dealId);
  if (
    current &&
    (current.title !== parsed.data.title || (current.notes ?? null) !== (parsed.data.notes ?? null) || (contactId !== undefined && contactId !== current.contactId))
  ) {
    await syncDealOutside(dealId);
  }
  // Einmaliges Projekt: eine offene Jahres-Erinnerung ist damit erledigt
  if (oneOff) {
    await db
      .update(tasks)
      .set({ doneAt: new Date() })
      .where(and(eq(tasks.dealId, dealId), eq(tasks.kind, "jahrestermin"), isNull(tasks.doneAt)));
  }
  refresh();
  return {};
}

// Nummern oder „Rechnung an“ geändert: Rückfragen erledigen, Zahlung neu prüfen und gleich in Lexware abgleichen,
// damit der Vorgang nicht bis zum nächsten Cronjob in der alten Phase hängt
async function afterNumbersChanged(
  dealId: number,
  before: { companyId: number; billingCompanyId: number | null; offerNumber: string | null; invoiceNumber: string | null },
  after: { offerNumber: string | null; invoiceNumber: string | null; billingCompanyId: number | null },
) {
  await resolveVoucherQuestions([after.offerNumber, after.invoiceNumber], after.billingCompanyId ?? before.companyId);
  const changed =
    before.offerNumber !== after.offerNumber || before.invoiceNumber !== after.invoiceNumber || before.billingCompanyId !== after.billingCompanyId;
  if (!changed) return;
  try {
    await quickReconcile();
  } catch (e) {
    console.error("Lexware-Abgleich nach geänderter Belegnummer fehlgeschlagen:", e);
  }
  await refreshPaymentTasks([dealId]);
}

// Antwort auf „Hast du als Subunternehmer für … gearbeitet?“: Rechnung an diese Firma (oder wieder an den Endkunden)
export async function setBillingCompanyAction(dealId: number, companyId: number | null) {
  await getCurrentUser();
  const [current] = await db
    .select({ companyId: deals.companyId, billingCompanyId: deals.billingCompanyId, offerNumber: deals.offerNumber, invoiceNumber: deals.invoiceNumber })
    .from(deals)
    .where(eq(deals.id, dealId));
  if (!current) return;
  const billingCompanyId = companyId && companyId !== current.companyId ? companyId : null;
  await db.update(deals).set({ billingCompanyId }).where(eq(deals.id, dealId));
  await afterNumbersChanged(dealId, current, { offerNumber: current.offerNumber, invoiceNumber: current.invoiceNumber, billingCompanyId });
  refresh();
}

export async function moveDealAction(
  dealId: number,
  stage: (typeof STAGES)[number],
  lost?: { reason: (typeof LOST_REASONS)[number]; note?: string; competitor?: string },
  // „Bezahlt“ von Hand nur mit abgetipptem Projektnamen; sonst setzt es der Lexware-Abgleich
  paidConfirm?: string,
) {
  await getCurrentUser();
  z.enum(STAGES).parse(stage);
  if (stage === "bezahlt") {
    const [deal] = await db.select({ title: deals.title }).from(deals).where(eq(deals.id, dealId));
    if (!deal || !sameTitle(String(paidConfirm ?? ""), deal.title)) throw new Error("„Bezahlt“ wurde nicht bestätigt.");
  }
  if (lost) z.enum(LOST_REASONS).parse(lost.reason);
  await changeStage(dealId, stage, lost && { reason: lost.reason, note: lost.note });
  if (stage === "verloren" && lost?.competitor?.trim()) {
    await db.update(deals).set({ competitorId: await resolveCompetitor(lost.competitor) }).where(eq(deals.id, dealId));
  }
  // Gleich in Lexware nach passendem Angebot bzw. Rechnung schauen, statt auf den nächsten Cronjob zu warten
  if (["angebot", "beauftragt", "bearbeitung", "erledigt"].includes(stage)) {
    try {
      await quickReconcile();
    } catch (e) {
      console.error("Lexware-Abgleich nach Phasenwechsel fehlgeschlagen:", e);
    }
  }
  refresh();
}

// Wettbewerber per Name finden oder als neue Firma der Art „wettbewerber“ anlegen
async function resolveCompetitor(name: string): Promise<number> {
  const clean = name.trim().slice(0, 255);
  const [existing] = await db.select({ id: companies.id }).from(companies).where(eq(companies.name, clean));
  if (existing) return existing.id;
  const [inserted] = await db.insert(companies).values({ name: clean, kind: "wettbewerber" });
  return inserted.insertId;
}

// Wettbewerber eines verlorenen Vorgangs nachtragen oder ändern (leer = entfernen)
export async function setCompetitorAction(dealId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const name = text(form, "competitor")?.trim();
  await db.update(deals).set({ competitorId: name ? await resolveCompetitor(name) : null }).where(eq(deals.id, dealId));
  refresh();
  return {};
}

// Eigene Sterne-Bewertung einer Firma; null = Vorschlag der App gilt wieder
export async function setRatingAction(companyId: number, rating: number | null, note: string | null) {
  await getCurrentUser();
  const value = rating === null ? null : Math.max(0, Math.min(5, Math.round(rating)));
  await db
    .update(companies)
    .set({ rating: value, ratingNote: value === null ? null : note?.trim() || null })
    .where(eq(companies.id, companyId));
  refresh();
}

// Titel, Notiz und Ansprechpartner stehen im Kalendertermin, der Titel auch im Website-Event (als Vorschlag).
// Ein Fehler beim Abgleich hält das Speichern nicht auf: er wird geloggt, am Vorgang vermerkt und per Cronjob wiederholt.
// Liefert einen Hinweis, wenn Kalender oder Website nicht nachgezogen werden konnten.
async function syncDealOutside(dealId: number): Promise<string | undefined> {
  try {
    await syncDealCalendar(dealId);
  } catch (e) {
    console.error(`Kalenderabgleich für Vorgang ${dealId} fehlgeschlagen:`, e);
  }
  try {
    await syncDealWebsite(dealId);
  } catch (e) {
    console.error(`Website-Abgleich für Vorgang ${dealId} fehlgeschlagen:`, e);
  }
  const [state] = await db.select({ calendar: deals.calendarError, website: deals.websiteError }).from(deals).where(eq(deals.id, dealId));
  const failed = [state?.calendar && "Outlook-Kalender", state?.website && "Website-Event"].filter(Boolean);
  if (failed.length) return `Gespeichert, aber ${failed.join(" und ")} noch nicht aktualisiert. Das CRM versucht es in den nächsten 15 Minuten erneut.`;
}

async function syncPersonOutside(personId: number) {
  try {
    await syncPersonCalendars(personId);
  } catch (e) {
    console.error(`Kalenderabgleich für Person ${personId} fehlgeschlagen:`, e);
  }
}

async function syncCompanyOutside(companyId: number) {
  try {
    await syncCompanyCalendars(companyId);
  } catch (e) {
    console.error(`Kalenderabgleich für Firma ${companyId} fehlgeschlagen:`, e);
  }
}

export async function renameDealAction(dealId: number, title: string): Promise<{ error?: string; warning?: string }> {
  await getCurrentUser();
  const clean = title.trim().slice(0, 255);
  if (!clean) return { error: "Der Name darf nicht leer sein." };
  await db.update(deals).set({ title: clean }).where(eq(deals.id, dealId));
  const warning = await syncDealOutside(dealId);
  refresh();
  return { warning };
}

export async function renameCompanyAction(companyId: number, name: string): Promise<{ error?: string }> {
  await getCurrentUser();
  const clean = name.trim().slice(0, 255);
  if (!clean) return { error: "Der Name darf nicht leer sein." };
  if (await fromLexware(companyId)) return { error: "Der Name kommt aus Lexware. Bitte dort ändern." };
  await db.update(companies).set({ name: clean }).where(eq(companies.id, companyId));
  await syncCompanyOutside(companyId);
  refresh();
  return {};
}

// Drehort mit Adresse und Koordinaten (aus der Adresssuche)
export type PlaceGeo = Omit<Place, "label" | "website">;
// Vorschlag aus eigenen Daten; ohne Koordinaten wird er beim Auswählen über Google bestätigt
export type LocalPlace = { label: string; hint: string; geo: PlaceGeo | null };

export type Planning = {
  // Produktion vor Ort oder nur Nachbearbeitung im Homeoffice (dann sind die Tage Arbeitszeiten zu Hause)
  art: DealArt;
  location: string;
  place: PlaceGeo | null;
  localPlaces: LocalPlace[];
  days: { id?: number; day: string; startTime: string; endTime: string }[];
  postStart: string | null;
  postEnd: string | null;
  blockContinuous: boolean;
  // Anfrage oder Angebot: beim Anlegen eines Produktionstags fragt das Formular, ob der Auftrag bestätigt ist
  unconfirmed?: boolean;
  calendarError?: string | null;
  // Schätzgenauigkeit der Postproduktion (1,4 = dauert im Schnitt 40 % länger als geplant); nur zum Anzeigen
  accuracy?: { factor: number; count: number } | null;
};

// Planung eines Vorgangs; als Drehort werden zuerst die Firmenadresse und frühere Drehorte vorgeschlagen
export async function loadPlanningAction(dealId: number): Promise<Planning | null> {
  await getCurrentUser();
  const [row] = await db
    .select({ deal: deals, company: companies.name, street: companies.street, zip: companies.zip, city: companies.city })
    .from(deals)
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .where(eq(deals.id, dealId));
  if (!row) return null;
  const days = await db.select().from(productionDays).where(eq(productionDays.dealId, dealId)).orderBy(asc(productionDays.day), asc(productionDays.startTime));
  const { deal } = row;

  const localPlaces: LocalPlace[] = [];
  const companyAddress = [row.street, [row.zip, row.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  if (row.street && row.city) localPlaces.push({ label: `${row.company}, ${companyAddress}`, hint: "Firmenadresse", geo: null });
  const earlier = await db
    .select({ deal: deals, company: companies.name })
    .from(deals)
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .where(isNotNull(deals.locationLat))
    .orderBy(desc(deals.updatedAt))
    .limit(60);
  for (const e of earlier) {
    if (!e.deal.location || localPlaces.some((p) => p.label === e.deal.location)) continue;
    localPlaces.push({ label: e.deal.location, hint: e.deal.id === dealId ? "dieser Vorgang" : `zuletzt bei ${e.company}`, geo: geoOf(e.deal) });
  }

  return {
    art: deal.art,
    location: deal.location ?? "",
    place: geoOf(deal),
    localPlaces,
    days: days.map((d) => ({ id: d.id, day: d.day, startTime: d.startTime, endTime: d.endTime })),
    postStart: row.deal.postStart,
    postEnd: row.deal.postEnd,
    accuracy: await estimateAccuracy(),
    blockContinuous: row.deal.blockContinuous,
    unconfirmed: deal.stage === "anfrage" || deal.stage === "angebot",
    calendarError: row.deal.calendarError,
  };
}

function geoOf(deal: typeof deals.$inferSelect): PlaceGeo | null {
  if (deal.locationLat === null || deal.locationLng === null) return null;
  return { street: deal.locationStreet, zip: deal.locationZip, city: deal.locationCity, country: deal.locationCountry, lat: deal.locationLat, lng: deal.locationLng };
}

const planningSchema = z.object({
  art: z.enum(DEAL_ARTEN),
  location: z.string().trim().max(500),
  place: z
    .object({
      street: z.string().max(255).nullable(),
      zip: z.string().max(16).nullable(),
      city: z.string().max(120).nullable(),
      country: z.string().length(2).nullable(),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .nullable(),
  days: z
    .array(
      z
        .object({
          id: z.number().optional(),
          day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bitte für jeden Termin ein Datum angeben."),
          startTime: z.string().regex(/^\d{2}:\d{2}$/, "Bitte Uhrzeiten angeben."),
          endTime: z.string().regex(/^\d{2}:\d{2}$/, "Bitte Uhrzeiten angeben."),
        })
        .refine((d) => d.endTime > d.startTime, "Das Ende muss nach dem Beginn liegen."),
    )
    .max(60),
  postStart: z.string().nullable(),
  postEnd: z.string().nullable(),
  blockContinuous: z.boolean(),
});

// beauftragen: Antwort „Ja“ auf „Ist der Auftrag bestätigt?“ – der Vorgang wandert danach auf „Beauftragt“
export async function savePlanningAction(dealId: number, input: Planning, beauftragen = false): Promise<{ error?: string; calendarError?: string | null }> {
  await getCurrentUser();
  const parsed = planningSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const data = parsed.data;
  if (data.postStart && data.postEnd && data.postEnd < data.postStart) return { error: "Die Abgabe der Nachbearbeitung liegt vor dem Starttag." };

  const existing = await db.select().from(productionDays).where(eq(productionDays.dealId, dealId));
  const keep = new Set(data.days.map((d) => d.id).filter(Boolean));
  // Entfernte Tage: Termin löschen, dann Zeile löschen
  for (const old of existing.filter((e) => !keep.has(e.id))) {
    if (old.eventId) {
      try {
        await graphSend("DELETE", `/users/${encodeURIComponent(mailboxes()[0])}/events/${encodeURIComponent(old.eventId)}`);
      } catch (e) {
        console.error("Kalendertermin konnte nicht gelöscht werden:", e);
      }
    }
    await db.delete(productionDays).where(eq(productionDays.id, old.id));
  }
  for (const d of data.days) {
    const values = { day: d.day, startTime: d.startTime, endTime: d.endTime };
    if (d.id && existing.some((e) => e.id === d.id)) await db.update(productionDays).set(values).where(eq(productionDays.id, d.id));
    else await db.insert(productionDays).values({ ...values, dealId });
  }
  const firstDay = [...data.days].sort((a, b) => a.day.localeCompare(b.day))[0]?.day;
  // Nur Nachbearbeitung: kein Drehort (der Kalender nimmt das Homeoffice), kein durchgehendes Blocken
  const home = data.art === "nachbearbeitung";
  if (home) data.location = "";
  await db
    .update(deals)
    .set({
      art: data.art,
      location: data.location || null,
      // Koordinaten nur zusammen mit einem Drehort; Freitext hat keine
      locationStreet: data.location && data.place ? data.place.street : null,
      locationZip: data.location && data.place ? data.place.zip : null,
      locationCity: data.location && data.place ? data.place.city : null,
      locationCountry: data.location && data.place ? data.place.country : null,
      locationLat: data.location && data.place ? data.place.lat : null,
      locationLng: data.location && data.place ? data.place.lng : null,
      postStart: data.postStart || null,
      postEnd: data.postEnd || null,
      // Solange die Postproduktion noch nicht begonnen hat, ist ein geänderter Zieltag der Plan (für die Schätzgenauigkeit);
      // danach zählt er als Verlängerung
      ...((!data.postStart || data.postStart >= todayIso()) && { postEndPlanned: data.postEnd || null }),
      blockContinuous: home ? false : data.blockContinuous,
      // Projektdatum (und Ordnername) folgen dem ersten Termin, sonst dem Start der Nachbearbeitung
      ...((firstDay || data.postStart) && { projectDate: firstDay ?? data.postStart }),
    })
    .where(eq(deals.id, dealId));
  const [current] = beauftragen === true ? await db.select({ stage: deals.stage }).from(deals).where(eq(deals.id, dealId)) : [];
  if (current && (current.stage === "anfrage" || current.stage === "angebot")) {
    // changeStage gleicht Kalender („(unbestätigt)“ fällt weg) und Website-Event selbst ab
    await changeStage(dealId, "beauftragt");
    try {
      await quickReconcile();
    } catch (e) {
      console.error("Lexware-Abgleich nach Phasenwechsel fehlgeschlagen:", e);
    }
  } else {
    await syncDealCalendar(dealId);
    await syncDealWebsite(dealId);
  }
  const [after] = await db.select({ e: deals.calendarError }).from(deals).where(eq(deals.id, dealId));
  refresh();
  return { calendarError: after?.e ?? null };
}

// Adresssuche (Google Places); null heißt: keine Vorschläge, von Hand tippen
export async function placeSearchAction(input: string, sessionToken: string) {
  await getCurrentUser();
  return autocomplete(input.slice(0, 200), sessionToken.slice(0, 64));
}

export async function placeDetailsAction(placeId: string, sessionToken: string, name: string, withWebsite: boolean) {
  await getCurrentUser();
  return placeDetails(placeId, sessionToken.slice(0, 64), name.slice(0, 200), withWebsite);
}

export async function resolveAddressAction(text: string) {
  await getCurrentUser();
  return resolveAddress(text.slice(0, 300), "");
}

// Lieferant von Hand beim Projekt eintragen; ein unbekannter Name legt einen neuen Lieferanten an
export async function addSupplierAction(dealId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const name = text(form, "name")?.trim().slice(0, 255);
  if (!name) return { error: "Bitte einen Lieferanten wählen oder eingeben." };
  const [existing] = await db.select({ id: companies.id }).from(companies).where(eq(companies.name, name));
  const companyId = existing?.id ?? (await db.insert(companies).values({ name, kind: "lieferant" }))[0].insertId;
  const values = { note: text(form, "note")?.trim().slice(0, 255) || null, costNet: amount.parse(text(form, "costNet")) };
  await db.insert(dealSuppliers).values({ dealId, companyId, ...values }).onDuplicateKeyUpdate({ set: values });
  refresh();
  return {};
}

export async function updateSupplierAction(id: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  await db
    .update(dealSuppliers)
    .set({ note: text(form, "note")?.trim().slice(0, 255) || null, costNet: amount.parse(text(form, "costNet")) })
    .where(eq(dealSuppliers.id, id));
  refresh();
  return {};
}

export async function removeSupplierAction(id: number) {
  await getCurrentUser();
  await db.delete(dealSuppliers).where(eq(dealSuppliers.id, id));
  refresh();
}

// Website-Event: Rückfrage beantworten, „öffentlich ankündigen“ umschalten
export async function linkWebsiteEventAction(dealId: number, eventId: number) {
  await getCurrentUser();
  await linkWebsiteEvent(dealId, z.number().int().positive().parse(eventId));
  refresh();
}

export async function ownWebsiteEventAction(dealId: number) {
  await getCurrentUser();
  await ownWebsiteEvent(dealId);
  refresh();
}

export async function uploadWebsiteImageAction(dealId: number, form: FormData): Promise<{ error?: string }> {
  await getCurrentUser();
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Kein Bild ausgewählt." };
  if (!file.type.startsWith("image/")) return { error: "Bitte ein Foto wählen." };
  try {
    await uploadWebsiteImage(dealId, file);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  refresh();
  return {};
}

export async function setWebsitePublicAction(dealId: number, value: boolean) {
  await getCurrentUser();
  await setWebsitePublic(dealId, value === true);
  refresh();
}

export async function loadOlderMailsAction(companyId: number): Promise<{ added?: number; error?: string }> {
  await getCurrentUser();
  try {
    const added = await loadOlderMails(companyId);
    refresh();
    return { added };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function mergeCompanyAction(fromId: number, intoId: number): Promise<{ error?: string }> {
  await getCurrentUser();
  const result = await mergeCompanies(z.number().int().parse(fromId), z.number().int().parse(intoId));
  if ("error" in result) return result;
  // Die Vorgänge der aufgelösten Firma stehen jetzt unter dem Namen der behaltenen
  await syncCompanyOutside(result.keptId);
  refresh();
  redirect(`/firmen/${result.keptId}`);
}

// Schalter „Reserviert/Bestätigt“ auf der Startseite: Anfrage oder Angebot → Beauftragt
export async function confirmDealAction(dealId: number): Promise<{ from?: "anfrage" | "angebot"; error?: string }> {
  await getCurrentUser();
  const [deal] = await db.select({ stage: deals.stage }).from(deals).where(eq(deals.id, z.number().int().parse(dealId)));
  if (!deal) return { error: "Vorgang nicht gefunden." };
  if (deal.stage !== "anfrage" && deal.stage !== "angebot") return { error: "Der Vorgang ist schon beauftragt." };
  await moveDealAction(dealId, "beauftragt");
  return { from: deal.stage };
}

// Für Formulare mit gebundenen Argumenten (FormData wird ignoriert)
export async function advanceDealAction(dealId: number, stage: "angebot" | "beauftragt" | "bearbeitung" | "erledigt" | "rechnung") {
  await moveDealAction(dealId, stage);
}

export async function deleteDealAction(dealId: number) {
  await getCurrentUser();
  await deleteDealEvents(dealId);
  await deleteDealWebsite(dealId);
  await db.delete(deals).where(eq(deals.id, dealId));
  redirect("/vorgaenge");
}

const companySchema = z.object({
  name: z.string().trim().min(1, "Der Firmenname fehlt."),
  folderName: optionalText,
  street: optionalText,
  zip: optionalText,
  city: optionalText,
  website: optionalText,
  phone: optionalText,
  email: optionalText,
  emailDomain: optionalText,
  industry: optionalText,
  notes: optionalText,
  kind: z.enum(COMPANY_KINDS).catch("kunde"),
  // leer = kein Erfahrungswert, dann gilt allein Lexware (bzw. 14 Tage)
  paymentTermDays: optionalText
    .transform((v) => (v == null ? null : Number(v)))
    .refine((v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 180), "Zahlungsziel bitte in ganzen Tagen angeben, z. B. 30 (höchstens 180)."),
});

async function companyValues(form: FormData) {
  const parsed = companySchema.safeParse(
    Object.fromEntries(Object.keys(companySchema.shape).map((k) => [k, text(form, k)])),
  );
  if (!parsed.success) return parsed;
  const tags = await pickTags(form.getAll("tags").map(String), parsed.data.kind);
  return { ...parsed, data: { ...parsed.data, tags } };
}

export async function createCompanyAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const parsed = await companyValues(form);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const [inserted] = await db.insert(companies).values({
    ...parsed.data,
    folderName: parsed.data.folderName ?? suggestFolderName(parsed.data.name),
    emailDomain: parsed.data.emailDomain?.toLowerCase().replace(/^@/, "") ?? null,
  });
  redirect(`/firmen/${inserted.insertId}`);
}

export async function updateCompanyAction(companyId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const parsed = await companyValues(form);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  // Stammdaten von Lexware-Firmen kommen beim Abgleich aus Lexware und werden hier nicht gespeichert
  const { name, street, zip, city, phone, email, ...own } = parsed.data;
  const master = (await fromLexware(companyId)) ? {} : { name, street, zip, city, phone, email };
  const [before] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId));
  await db
    .update(companies)
    .set({ ...own, ...master, paymentTermDays: own.paymentTermDays ?? null, emailDomain: own.emailDomain?.toLowerCase().replace(/^@/, "") ?? null })
    .where(eq(companies.id, companyId));
  if ("name" in master && before && before.name !== master.name) await syncCompanyOutside(companyId);
  await refreshPaymentTasks();
  refresh();
  return {};
}

// Neuer Ansprechpartner: ein Name reicht (Vor- oder Nachname). Mit personId wird eine vorhandene Person
// der Firma zugeordnet statt einer neuen angelegt (Vorschlag „gibt es schon“).
export async function createContactAction(companyId: number | null, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const value = (key: string) => text(form, key)?.trim() || null;
  const email = value("email");
  const targetCompany = companyId ?? (Number(text(form, "companyId")) || null);
  const existing = Number(text(form, "personId")) || null;
  if (existing) {
    const [person] = await db.select({ id: people.id }).from(people).where(eq(people.id, existing));
    if (!person) return { error: "Diese Person gibt es nicht mehr. Bitte die Seite neu laden." };
    await affiliate(existing, targetCompany, { email, phone: value("phone"), position: value("position") });
    if (value("mobile")) await db.update(people).set({ mobile: value("mobile") }).where(and(eq(people.id, existing), isNull(people.mobile)));
  } else {
    const firstName = cleanName(value("firstName"));
    const lastName = cleanName(value("lastName"));
    if (!firstName && !lastName) return { error: "Bitte Vor- oder Nachnamen angeben." };
    // Gleiche Mail und gleicher Name bei einer anderen Firma: dieselbe Person, nur eine weitere Zuordnung
    const [same] = email ? (await selectContacts().where(sql`lower(${contacts.email}) = ${email.toLowerCase()}`)).filter((c) => sameName(c, { firstName, lastName })) : [];
    if (same) {
      await affiliate(same.personId, targetCompany, { email, phone: value("phone"), position: value("position") });
    } else {
      await createContact({ companyId: targetCompany, firstName, lastName, email, phone: value("phone"), mobile: value("mobile"), position: value("position") });
    }
  }
  // Erste bekannte Firmen-Domain gleich mitlernen
  if (targetCompany && domainOf(email)) {
    const [company] = await db.select({ d: companies.emailDomain }).from(companies).where(eq(companies.id, targetCompany));
    if (company && !company.d) {
      await db.update(companies).set({ emailDomain: domainOf(email) }).where(eq(companies.id, targetCompany));
    }
  }
  refresh();
  return {};
}

export async function addActivityAction(
  target: { companyId: number | null; dealId: number | null },
  _: FormState,
  form: FormData,
): Promise<FormState> {
  await getCurrentUser();
  const body = text(form, "body")?.trim();
  if (!body) return { error: "Bitte etwas eintragen." };
  const when = whenFromForm(form);
  if (when === "invalid") return { error: WHEN_ERROR };
  const unreached = form.get("unreached") === "1";
  const type = unreached || form.get("type") === "anruf" ? "anruf" : "notiz";
  // Auf der Firmenseite kommt das Projekt aus den Pills („Nur Firma“ = leer)
  const dealId = target.dealId ?? (await dealOfCompany(Number(text(form, "dealId")) || null, target.companyId));
  const [inserted] = await db.insert(activities).values({ ...target, dealId, type, body, ...(when && { createdAt: when }) });
  const companyId = target.companyId ?? (dealId ? (await db.select({ c: deals.companyId }).from(deals).where(eq(deals.id, dealId)))[0]?.c ?? null : null);
  const personIds = await peopleFromForm(form, companyId);
  if (personIds.length) await db.insert(activityPeople).values(personIds.map((personId) => ({ activityId: inserted.insertId, personId })));
  // Wiedervorlage aus dem Popup: Aufgabe „Firma: nachfassen – erster Satz“, mit denselben Personen
  const followUp = text(form, "followUp");
  if (followUp && /^\d{4}-\d{2}-\d{2}$/.test(followUp)) {
    const name = companyId ? await companyName(companyId) : null;
    const first = body.split(/\n|(?<=[.!?])\s/)[0].slice(0, 120);
    const todo = unreached ? "erneut anrufen" : `nachfassen – ${first}`;
    const [task] = await db.insert(tasks).values({ title: `${name ? `${name.trim()}: ` : ""}${todo}`.slice(0, 255), dueDate: followUp, companyId, dealId });
    if (personIds.length) await db.insert(taskPeople).values(personIds.map((personId) => ({ taskId: task.insertId, personId })));
  }
  refresh();
  return {};
}

const WHEN_ERROR = "Bitte einen gültigen Zeitpunkt angeben, der nicht in der Zukunft liegt.";

// „Wann“ aus dem Formular: ISO-Zeitpunkt, im Browser aus der Ortszeit umgerechnet. Leer = jetzt (undefined).
// Ein paar Minuten Vorlauf sind erlaubt (Uhren von Handy und Server laufen nie ganz gleich).
function whenFromForm(form: FormData): Date | undefined | "invalid" {
  const raw = text(form, "at")?.trim();
  if (!raw) return undefined;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + 10 * 60_000 || date.getFullYear() < 2000) return "invalid";
  return date;
}

// Nur Notizen, Anrufe und Termin-Einträge lassen sich ändern; Phasenwechsel und verschickte Mails halten fest, was passiert ist
async function editableActivity(activityId: number) {
  const [row] = await db.select().from(activities).where(eq(activities.id, activityId));
  return row && (row.type === "notiz" || row.type === "anruf" || row.type === "termin" || row.type === "whatsapp") ? row : null;
}

// Notiz oder Anruf nachträglich ändern: Text, Art, Zeitpunkt und „Mit wem?“ (das Projekt über die Pill im Eintrag)
export async function updateActivityAction(activityId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const row = await editableActivity(activityId);
  if (!row) return { error: "Dieser Eintrag lässt sich nicht bearbeiten." };
  const body = text(form, "body")?.trim();
  if (!body) return { error: "Bitte etwas eintragen." };
  const when = whenFromForm(form);
  if (when === "invalid") return { error: WHEN_ERROR };
  // Termin und WhatsApp bleiben, was sie sind; Notiz und Anruf lassen sich ineinander umwandeln
  const type = row.type === "termin" || row.type === "whatsapp" ? row.type : form.get("type") === "anruf" ? "anruf" : "notiz";
  const companyId = row.companyId ?? (row.dealId ? (await db.select({ c: deals.companyId }).from(deals).where(eq(deals.id, row.dealId)))[0]?.c ?? null : null);
  const personIds = await peopleFromForm(form, companyId);
  await db.transaction(async (tx) => {
    await tx.update(activities).set({ body, type, createdAt: when ?? row.createdAt, editedAt: new Date() }).where(eq(activities.id, activityId));
    await tx.delete(activityPeople).where(eq(activityPeople.activityId, activityId));
    if (personIds.length) await tx.insert(activityPeople).values(personIds.map((personId) => ({ activityId, personId })));
  });
  refresh();
  return {};
}

export async function deleteActivityAction(activityId: number): Promise<{ error?: string }> {
  await getCurrentUser();
  if (!(await editableActivity(activityId))) return { error: "Dieser Eintrag lässt sich nicht löschen." };
  await db.delete(activities).where(eq(activities.id, activityId));
  refresh();
  return {};
}

// Person einer Firma zuordnen: vorhandene Zuordnung wiederverwenden (war sie „früher“, ist sie wieder aktuell)
// und nur leere Felder ergänzen, sonst eine neue anlegen. Liefert die Zuordnungs-ID.
async function affiliate(personId: number, companyId: number | null, fields: { email?: string | null; phone?: string | null; position?: string | null } = {}) {
  const [existing] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.personId, personId), companyId ? eq(contacts.companyId, companyId) : isNull(contacts.companyId)))
    .orderBy(sql`${contacts.endedAt} is not null`, asc(contacts.id))
    .limit(1);
  if (existing) {
    await db
      .update(contacts)
      .set({
        endedAt: null,
        email: existing.email ?? fields.email ?? null,
        phone: existing.phone ?? fields.phone ?? null,
        position: existing.position ?? fields.position ?? null,
      })
      .where(eq(contacts.id, existing.id));
    return existing.id;
  }
  const [row] = await db.insert(contacts).values({ personId, companyId, email: fields.email ?? null, phone: fields.phone ?? null, position: fields.position ?? null });
  return row.insertId;
}

// Ansprechpartner aus dem Formular: gewählter Kontakt der Firma (contactId) oder neu eingetippter Name (newContact)
async function contactFromForm(form: FormData, companyId: number, keep?: number | null): Promise<number | null | undefined> {
  if (!form.has("contactId") && !form.has("newContact")) return undefined;
  const name = text(form, "newContact")?.trim();
  if (name) {
    const parts = name.split(/\s+/).slice(0, 6);
    const [firstName, lastName] = parts.length === 1 ? [parts[0], null] : [parts.slice(0, -1).join(" "), parts[parts.length - 1]];
    return (await createContact({ companyId, firstName: firstName.slice(0, 120), lastName: lastName?.slice(0, 120) ?? null })).contactId;
  }
  const id = Number(text(form, "contactId")) || null;
  if (!id) return null;
  // der bisherige Ansprechpartner bleibt gültig, auch wenn er (aus alten Daten) bei einer anderen Firma steht
  if (keep && id === keep) return id;
  const [own] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, id), eq(contacts.companyId, companyId)));
  return own?.id ?? null;
}

async function dealContact(form: FormData, companyId: number, fromMail: number | null): Promise<number | null> {
  const chosen = await contactFromForm(form, companyId);
  if (chosen !== undefined) return chosen;
  if (!fromMail) return null;
  const [own] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, fromMail), eq(contacts.companyId, companyId)));
  return own?.id ?? null;
}

// „Mit wem?“ aus dem Formular: ausgewählte Personen (personId) und neu eingetippte Namen (newPerson),
// die als Kontakt der Firma angelegt werden. Ein Wort = Vorname („Alex“), sonst das letzte Wort als Nachname.
async function peopleFromForm(form: FormData, companyId: number | null): Promise<number[]> {
  const asked = [...new Set(form.getAll("personId").map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  // nur Personen, die es (noch) gibt – z. B. nicht eine, die in einem anderen Tab zusammengeführt wurde
  const ids = asked.length ? (await db.select({ id: people.id }).from(people).where(inArray(people.id, asked))).map((p) => p.id) : [];
  for (const raw of form.getAll("newPerson").map(String)) {
    const parts = raw.trim().split(/\s+/).filter(Boolean).slice(0, 6);
    if (!parts.length) continue;
    const [firstName, lastName] = parts.length === 1 ? [parts[0], null] : [parts.slice(0, -1).join(" "), parts[parts.length - 1]];
    ids.push((await createContact({ companyId, firstName: firstName.slice(0, 120), lastName: lastName?.slice(0, 120) ?? null })).personId);
  }
  return [...new Set(ids)];
}

// Gehört der Vorgang zur Firma? Sonst keine Zuordnung. Lieferanten dürfen jedem Kundenprojekt zugeordnet werden
async function dealOfCompany(dealId: number | null, companyId: number | null): Promise<number | null> {
  if (!dealId || !companyId) return null;
  const [[deal], [company]] = await Promise.all([
    db.select({ companyId: deals.companyId }).from(deals).where(eq(deals.id, dealId)),
    db.select({ kind: companies.kind }).from(companies).where(eq(companies.id, companyId)),
  ]);
  if (!deal) return null;
  return deal.companyId === companyId || company?.kind === "lieferant" ? dealId : null;
}

// Lieferant beim Projekt eintragen, falls noch nicht vorhanden
async function linkSupplier(dealId: number, companyId: number) {
  await db.insert(dealSuppliers).values({ dealId, companyId }).onDuplicateKeyUpdate({ set: { dealId } });
}

// Automatisch eingetragenen Lieferanten wieder entfernen, wenn nichts mehr dafür spricht
// (keine Notiz, keine Kosten, keine Mails mehr in diesem Projekt)
async function unlinkSupplierIfUnused(dealId: number, companyId: number) {
  const [row] = await db.select().from(dealSuppliers).where(and(eq(dealSuppliers.dealId, dealId), eq(dealSuppliers.companyId, companyId)));
  if (!row || row.note || row.costNet !== null) return;
  const [mail] = await db.select({ id: emails.id }).from(emails).where(and(eq(emails.dealId, dealId), eq(emails.companyId, companyId))).limit(1);
  if (!mail) await db.delete(dealSuppliers).where(eq(dealSuppliers.id, row.id));
}

// Mail einem Projekt zuordnen, umhängen oder lösen. Eine Unterhaltung gehört immer geschlossen zu einem Projekt:
// alle Mails desselben Verlaufs bei derselben Firma bekommen dieselbe Zuordnung.
async function assignMailToDeal(mailId: number, dealId: number | null) {
  const [mail] = await db.select().from(emails).where(eq(emails.id, mailId));
  if (!mail) return;
  const target = await dealOfCompany(dealId, mail.companyId);
  if (mail.conversationId && mail.companyId) {
    await db
      .update(emails)
      .set({ dealId: target })
      .where(and(eq(emails.conversationId, mail.conversationId), eq(emails.companyId, mail.companyId)));
  } else {
    await db.update(emails).set({ dealId: target }).where(eq(emails.id, mailId));
  }
  // Mail eines Lieferanten zu einem Kundenprojekt: Lieferant dort eintragen bzw. beim alten Projekt aufräumen
  if (!mail.companyId) return;
  const [company] = await db.select({ kind: companies.kind }).from(companies).where(eq(companies.id, mail.companyId));
  if (company?.kind !== "lieferant") return;
  if (target) await linkSupplier(target, mail.companyId);
  if (mail.dealId && mail.dealId !== target) await unlinkSupplierIfUnused(mail.dealId, mail.companyId);
}

// Eintrag im Verlauf einem Projekt zuordnen, umhängen oder lösen (dealId = null)
export async function assignEntryAction(entry: { kind: "mail" | "activity"; id: number }, dealId: number | null) {
  await getCurrentUser();
  if (entry.kind === "mail") {
    await assignMailToDeal(entry.id, dealId);
  } else {
    const [activity] = await db.select().from(activities).where(eq(activities.id, entry.id));
    if (!activity || activity.type === "phase") return;
    await db.update(activities).set({ dealId: await dealOfCompany(dealId, activity.companyId) }).where(eq(activities.id, entry.id));
  }
  refresh();
}

export async function createTaskAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const title = text(form, "title")?.trim();
  if (!title) return { error: "Bitte die Aufgabe beschreiben." };
  const companyId = Number(text(form, "companyId")) || null;
  const [task] = await db.insert(tasks).values({
    title,
    dueDate: text(form, "dueDate") || null,
    companyId,
    dealId: Number(text(form, "dealId")) || null,
  });
  const personIds = await peopleFromForm(form, companyId);
  if (personIds.length) await db.insert(taskPeople).values(personIds.map((personId) => ({ taskId: task.insertId, personId })));
  refresh();
  return {};
}

// Aufgabe geöffnet bearbeiten: Überschrift und weitere Infos
export async function updateTaskAction(taskId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const title = text(form, "title")?.trim();
  if (!title) return { error: "Bitte eine Überschrift eintragen." };
  const details = text(form, "details")?.trim() || null;
  await db.update(tasks).set({ title: title.slice(0, 255), details }).where(eq(tasks.id, taskId));
  refresh();
  return {};
}

// Aufgabe verschieben (Morgen, Nächste Woche oder ein Datum)
export async function moveTaskAction(taskId: number, dueDate: string): Promise<{ error?: string }> {
  await getCurrentUser();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(dueDate))) return { error: "Bitte ein gültiges Datum wählen." };
  // von Hand verschoben: automatische Anpassung (z. B. „Zahlung prüfen“ nach Lexware-Fälligkeit) greift nicht mehr
  await db.update(tasks).set({ dueDate, manualDue: true }).where(eq(tasks.id, taskId));
  refresh();
  return {};
}

// Angebot nachgefasst: Notiz im Vorgang und neue Frist, bis dahin verschwindet es aus „Angebote nachfassen“
export async function followUpDealAction(dealId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const due = text(form, "followUpDate") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due <= todayIso()) return { error: "Bitte eine neue Frist nach heute wählen." };
  const [deal] = await db.select({ companyId: deals.companyId, stage: deals.stage }).from(deals).where(eq(deals.id, dealId));
  if (!deal) return { error: "Vorgang nicht gefunden." };
  const note = text(form, "body")?.trim();
  await db.insert(activities).values({ companyId: deal.companyId, dealId, type: "notiz", body: note ? `Nachgefasst: ${note}` : "Nachgefasst" });
  await db.update(deals).set({ followUpDate: due }).where(eq(deals.id, dealId));
  refresh();
  return {};
}

export async function toggleTaskAction(taskId: number, done: boolean) {
  await getCurrentUser();
  await db.update(tasks).set({ doneAt: done ? new Date() : null }).where(eq(tasks.id, taskId));
  refresh();
}

export async function syncMailAction(): Promise<SyncResult | { error: string }> {
  await getCurrentUser();
  try {
    const result = await syncMailboxes();
    refresh();
    return result;
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Abruf fehlgeschlagen" };
  }
}

// Volltext einer Mail für die Zeitleiste
export async function mailTextAction(mailId: number): Promise<{ text: string } | { error: string }> {
  await getCurrentUser();
  const [mail] = await db.select({ mailbox: emails.mailbox, graphId: emails.graphId }).from(emails).where(eq(emails.id, mailId));
  if (!mail) return { error: "Mail nicht gefunden." };
  try {
    const { unique, full } = await messageText(mail.mailbox, mail.graphId);
    return { text: tidyMailText(unique || full) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Mail konnte nicht geladen werden." };
  }
}

export type KnownContact = {
  id: number;
  personId: number;
  // Zuordnung gehört zu einer anderen Firma: Position, Mail und Telefon werden für diese Firma neu angelegt
  elsewhere: string | null;
  firstName: string | null;
  lastName: string | null;
  position: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  fromLexware: boolean;
};

export type MailForContact = {
  text: string;
  suggestion: SignatureData & { email: string };
  company: {
    id: number;
    name: string;
    lexwareId: string | null;
    customerNumber: string | null;
    supplierNumber: string | null;
    lexwareArchived: boolean;
    emailDomain: string | null;
    website: string | null;
    street: string | null;
    zip: string | null;
    city: string | null;
  } | null;
  // schon gespeicherter Kontakt: Formular zeigt gespeichert und Signatur nebeneinander
  known: KnownContact | null;
  projects: ProjectOption[];
  hint: ReturnType<typeof hintProps> | null;
};

// Der Absender als gespeicherter Kontakt: über die Zuordnung der Mail, sonst über die Adresse (Namen dürfen
// nicht widersprechen), sonst gleicher Name ohne Mail bei der Firma
async function knownSender(mail: Email, address: string, name: { firstName: string | null; lastName: string | null }, companyId: number | null) {
  if (mail.contactId && !mail.outgoing) {
    const [byMail] = await selectContacts().where(eq(contacts.id, mail.contactId));
    if (byMail) return byMail;
  }
  if (address) {
    const [byAddress] = (
      await selectContacts()
        .where(sql`lower(${contacts.email}) = ${address.toLowerCase()}`)
        .orderBy(sql`${contacts.companyId} <=> ${companyId} desc`, sql`${contacts.endedAt} is not null`, desc(contacts.id))
    ).filter((c) => compatibleNames(c, name));
    if (byAddress) return byAddress;
  }
  if (!companyId) return null;
  const [byName] = (await selectContacts().where(and(eq(contacts.companyId, companyId), isNull(contacts.email)))).filter((c) => sameName(c, name));
  return byName ?? null;
}

// Volltext der Mail holen und Kontaktdaten aus der Signatur vorschlagen; companyId: vorbelegte Firma (Firmen-Zeitleiste)
export async function loadMailForContactAction(mailId: number, companyId?: number): Promise<MailForContact | { error: string }> {
  await getCurrentUser();
  const [mail] = await db.select().from(emails).where(eq(emails.id, mailId));
  if (!mail) return { error: "Mail nicht gefunden." };
  try {
    const { full, unique } = await messageText(mail.mailbox, mail.graphId);
    const address = mail.outgoing ? mail.toAddresses?.split(",")[0]?.trim() ?? "" : mail.fromAddress ?? "";
    // Bei gesendeten Mails steht unten die eigene Signatur, daher nur die Empfängeradresse auswerten
    const suggestion = parseSignature(mail.outgoing ? "" : unique, { name: mail.outgoing ? null : mail.fromName, address });
    const targetId = companyId ?? (await matchAddress(address))?.companyId ?? null;
    const [company] = targetId
      ? await db
          .select({
            id: companies.id,
            name: companies.name,
            lexwareId: companies.lexwareId,
            customerNumber: companies.customerNumber,
            supplierNumber: companies.supplierNumber,
            lexwareArchived: companies.lexwareArchived,
            emailDomain: companies.emailDomain,
            website: companies.website,
            street: companies.street,
            zip: companies.zip,
            city: companies.city,
          })
          .from(companies)
          .where(eq(companies.id, targetId))
      : [];
    const sender = await knownSender(mail, address, { firstName: cleanName(suggestion.firstName), lastName: cleanName(suggestion.lastName) }, company?.id ?? null);
    const elsewhere = sender?.companyId && sender.companyId !== company?.id ? await companyName(sender.companyId) : null;
    const known: KnownContact | null = sender
      ? {
          id: sender.id,
          personId: sender.personId,
          elsewhere: elsewhere ?? (sender.endedAt ? "früher" : null),
          firstName: sender.firstName,
          lastName: sender.lastName,
          position: sender.position,
          email: sender.email,
          phone: sender.phone,
          mobile: sender.mobile,
          fromLexware: sender.fromLexware,
        }
      : null;
    const projects = company ? (await projectsFor(company.id)).filter((p) => p.active) : [];
    const rating = company ? await ratingFor(company.id) : null;
    const hint = rating && rating.rating.stars !== null && rating.rating.stars <= 2 ? hintProps(rating) : null;
    return { text: tidyMailText(full), suggestion: { ...suggestion, email: address }, company: company ?? null, known, projects, hint };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Mail konnte nicht geladen werden." };
  }
}

const PERSON_FIELDS = ["firstName", "lastName", "mobile"] as const;
const AFFILIATION_FIELDS = ["position", "email", "phone"] as const;
const COMPANY_FIELDS = ["website", "street", "zip", "city"] as const;
// Bei Lexware-Ansprechpartnern führt Lexware: gefüllte Felder bleiben, leere darf das CRM ergänzen
const LEXWARE_CONTACT_FIELDS = new Set<string>(["firstName", "lastName", "email", "phone"]);

// Kontakt (und bei Bedarf Firma oder Lieferant) aus einer Mail anlegen und die Mail zuordnen.
// Ohne Abgleich werden vorhandene Einträge nur ergänzt. Mit Abgleich (compare) gilt, was angehakt ist („take“);
// Lexware-Felder bleiben dabei unangetastet.
export async function createContactFromMailAction(mailId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const value = (key: string) => text(form, key)?.trim() || null;
  const compare = form.get("compare") === "1";
  const takes = new Set(form.getAll("take").map(String));
  const chosenId = Number(text(form, "knownId")) || null;
  const [chosen] = chosenId ? await selectContacts().where(eq(contacts.id, chosenId)) : [];
  // Ist ein gespeicherter Kontakt gewählt, zählen beim Abgleich nur angehakte Namen; sonst die Eingabe
  const firstName = cleanName(value("firstName"));
  const lastName = cleanName(value("lastName"));
  if (!chosen && !firstName && !lastName) return { error: "Bitte Vor- oder Nachnamen angeben." };
  const companyId = await resolveCompany(form);
  if (!companyId) return { error: "Bitte eine Firma bzw. den Namen des Lieferanten angeben." };
  const email = value("email")?.toLowerCase() ?? null;

  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  const fill: Partial<typeof companies.$inferInsert> = {};
  // Die Adresse von Lexware-Firmen kommt aus Lexware
  const fillable = COMPANY_FIELDS.filter((key) => key === "website" || !company.lexwareId);
  // Abgleich gilt nur für die Firma, die im Formular verglichen wurde; wurde die Firma geändert, nur Leeres ergänzen
  const compared = compare && Number(text(form, "compareCompanyId")) === companyId;
  for (const key of fillable) {
    const v = value(key);
    if (!v) continue;
    if (compared ? takes.has(key) && v !== company[key] : !company[key]) fill[key] = v;
  }
  if (form.get("learnDomain") === "on" && !company.emailDomain && domainOf(email)) fill.emailDomain = domainOf(email);
  if (Object.keys(fill).length) await db.update(companies).set(fill).where(eq(companies.id, companyId));

  const person = { firstName, lastName, position: value("position"), phone: value("phone"), mobile: value("mobile") };
  // Gewählter Kontakt, sonst erst über die Mailadresse suchen, sonst denselben Namen in der Firma ohne Adresse
  // (z. B. aus Lexware importiert); über die Mail nur, wenn die Namen nicht widersprechen (geteilte Adressen wie info@)
  const [byEmail] = chosen
    ? []
    : email
      ? (await selectContacts().where(sql`lower(${contacts.email}) = ${email}`).orderBy(sql`${contacts.endedAt} is not null`, desc(contacts.id))).filter((c) => compatibleNames(c, person))
      : [];
  const [byName] = chosen || byEmail
    ? []
    : (await selectContacts().where(and(eq(contacts.companyId, companyId), isNull(contacts.email)))).filter((c) => sameName(c, person));
  const found = chosen ?? byEmail ?? byName;
  // Gefundene Person bei einer anderen Firma oder dort „früher“: die Mail gehört zur Zuordnung bei dieser Firma.
  // Ohne Firma und aktuell: diese Zuordnung bekommt einfach die Firma (unten). Danach die tatsächlich betroffene
  // Zuordnung neu lesen, damit „nur Leeres ergänzen“ deren Werte prüft und nicht die einer anderen.
  const moveTo = found && ((found.companyId !== null && found.companyId !== companyId) || found.endedAt);
  const [known] = found
    ? moveTo
      ? await selectContacts().where(eq(contacts.id, await affiliate(found.personId, companyId, { email, phone: person.phone, position: person.position })))
      : [found]
    : [];
  let contactId: number;
  if (known) {
    contactId = known.id;
    const input: Record<string, string | null> = { ...person, email };
    const lexware = known.fromLexware || !!chosen?.fromLexware;
    // angehakt (Abgleich) bzw. leer (ohne Abgleich); Lexware-Felder nur, wenn sie leer sind
    const take = (key: string, saved: string | null) =>
      !!input[key] &&
      input[key] !== saved &&
      (chosen && found === chosen ? takes.has(key) && !(lexware && LEXWARE_CONTACT_FIELDS.has(key) && saved) : !saved);
    // Position, Mail und Telefon einer gerade neu angelegten Zuordnung hat affiliate() schon gesetzt
    const own: Partial<typeof contacts.$inferInsert> = {};
    for (const key of AFFILIATION_FIELDS) if (take(key, known[key])) own[key] = input[key];
    if (!known.companyId) own.companyId = companyId;
    if (Object.keys(own).length) await db.update(contacts).set(own).where(eq(contacts.id, known.id));
    const personal: Partial<typeof people.$inferInsert> = {};
    if (chosen && found === chosen) {
      for (const key of PERSON_FIELDS) if (take(key, known[key])) personal[key] = input[key];
      // nie beide Namen leer
      const after = { firstName: personal.firstName ?? known.firstName, lastName: personal.lastName ?? known.lastName };
      if (!after.firstName && !after.lastName) {
        delete personal.firstName;
        delete personal.lastName;
      }
    } else {
      const names = mergeNames(known, person);
      if (names.firstName !== known.firstName) personal.firstName = names.firstName;
      if (names.lastName !== known.lastName) personal.lastName = names.lastName;
      if (!known.mobile && person.mobile) personal.mobile = person.mobile;
    }
    if (Object.keys(personal).length) await db.update(people).set(personal).where(eq(people.id, known.personId));
    if (Object.keys(own).length || Object.keys(personal).length) await syncPersonOutside(known.personId);
  } else {
    contactId = (await createContact({ ...person, companyId, email })).contactId;
  }

  const [before] = await db.select({ companyId: emails.companyId }).from(emails).where(eq(emails.id, mailId));
  await db.update(emails).set({ companyId, contactId, status: "zugeordnet" }).where(eq(emails.id, mailId));
  // Projekt nur ändern, wenn eins gewählt wurde oder die Mail die Firma wechselt; sonst bleibt die Zuordnung
  if (form.has("dealId") || before?.companyId !== companyId) await assignMailToDeal(mailId, Number(text(form, "dealId")) || null);
  await rematchOpenMails();
  refresh();
  return {};
}

export async function ignoreMailAction(mailId: number) {
  await getCurrentUser();
  await db.update(emails).set({ status: "ignoriert" }).where(eq(emails.id, mailId));
  refresh();
}

// Absender künftig ignorieren: bei Firmen-Domains die ganze Domain, sonst nur die Adresse
export async function ignoreSenderAction(mailId: number) {
  await getCurrentUser();
  const [mail] = await db.select().from(emails).where(eq(emails.id, mailId));
  if (!mail?.fromAddress) return;
  const pattern = domainOf(mail.fromAddress) ?? mail.fromAddress.toLowerCase();
  await db.insert(mailIgnore).values({ pattern }).onDuplicateKeyUpdate({ set: { pattern } });
  await db.update(emails).set({ status: "ignoriert" }).where(eq(emails.id, mailId));
  await rematchOpenMails();
  refresh();
}

export async function removeIgnoreAction(id: number) {
  await getCurrentUser();
  await db.delete(mailIgnore).where(eq(mailIgnore.id, id));
  refresh();
}

export async function taskFromMailAction(mailId: number) {
  await getCurrentUser();
  const [mail] = await db.select().from(emails).where(eq(emails.id, mailId));
  if (!mail) return;
  await db.insert(tasks).values({
    title: `Mail bearbeiten: ${mail.subject ?? "(ohne Betreff)"}`.slice(0, 255),
    dueDate: todayIso(),
    companyId: mail.companyId,
    dealId: mail.dealId,
  });
  if (mail.status === "neu" && mail.companyId) {
    await db.update(emails).set({ status: "zugeordnet" }).where(eq(emails.id, mailId));
  }
  refresh();
}

export async function linkVoucherAction(dealId: number, voucherId: string) {
  await getCurrentUser();
  await linkVoucher(dealId, voucherId);
  await refreshPaymentTasks([dealId]);
  refresh();
}

// Beleg gehört zu keinem Vorgang: ins Archiv, zählt weiter im Umsatz
export async function archiveVoucherAction(voucherId: string) {
  await getCurrentUser();
  await archiveVoucher(voucherId);
  refresh();
}

// Rückfrage „Eigener Vorgang“: Vorgang aus dem Beleg anlegen
export async function dealFromVoucherAction(voucherId: string): Promise<{ error?: string }> {
  return lexwareStep(() => createDealFromVoucher(voucherId));
}

const draftItem = z.object({
  name: z.string().trim().min(1, "Jede Position braucht eine Bezeichnung."),
  description: z.string().trim().optional(),
  quantity: z.number().positive("Menge muss größer als 0 sein."),
  unitName: z.string().trim().min(1),
  netPrice: z.number().min(0),
});

export async function createQuotationDraftAction(
  dealId: number,
  items: z.input<typeof draftItem>[],
): Promise<{ url: string } | { error: string }> {
  await getCurrentUser();
  const parsed = z.array(draftItem).min(1, "Mindestens eine Position angeben.").safeParse(items);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  try {
    const url = await createQuotationDraft(dealId, parsed.data);
    refresh();
    return { url };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Entwurf fehlgeschlagen" };
  }
}

export async function syncLexwareAction(): Promise<{ log: string[] } | { error: string }> {
  await getCurrentUser();
  try {
    await syncVouchers();
    const log = await reconcileDeals();
    refresh();
    return { log };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Abgleich fehlgeschlagen" };
  }
}

export async function sendDigestAction(): Promise<{ message: string } | { error: string }> {
  await getCurrentUser();
  try {
    const result = await sendDigest();
    return { message: result.sent ? `Montags-Mail mit ${result.total} Punkten verschickt.` : "Nichts offen, deshalb keine Mail." };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Versand fehlgeschlagen" };
  }
}

export async function saveAutoReplyAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const domain = text(form, "domain")?.trim() ?? "";
  const body = text(form, "text")?.trim() ?? "";
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain.replace(/^@/, ""))) return { error: "Bitte eine gültige Domain angeben, z. B. bergander-film.de" };
  if (body.length < 20) return { error: "Der Antworttext ist zu kurz." };
  await saveAutoReplySettings({ enabled: form.get("enabled") === "on", domain, text: body });
  refresh();
  return {};
}

export async function saveServiceTagsAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const list = (text(form, "tags") ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!list.length) return { error: "Mindestens eine Kategorie angeben." };
  await saveServiceTagOptions(list);
  refresh();
  return {};
}

export async function saveFolderTemplateAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const value = (text(form, "template") ?? "")
    .split("\n")
    .map((l) => l.trim().replace(/^\/+|\/+$/g, ""))
    .filter((l) => l && !l.split("/").some((p) => p.trim() === ".." || p.trim() === "."))
    .join("\n");
  await db.insert(appState).values({ key: "folder_template", value }).onDuplicateKeyUpdate({ set: { value } });
  refresh();
  return {};
}

export async function importLexwareAction(): Promise<LexwareSyncResult | { error: string }> {
  await getCurrentUser();
  try {
    const result = await syncLexwareContacts();
    await rematchOpenMails();
    refresh();
    return result;
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Abgleich fehlgeschlagen" };
  }
}

async function fromLexware(companyId: number) {
  const [company] = await db.select({ lexwareId: companies.lexwareId }).from(companies).where(eq(companies.id, companyId));
  return !!company?.lexwareId;
}

// Lexware-Aktionen auf der Firmenseite und bei den Dubletten; Fehler kommen als Text zurück
async function lexwareStep(fn: () => Promise<unknown>): Promise<{ error?: string }> {
  await getCurrentUser();
  try {
    await fn();
    await rematchOpenMails();
    refresh();
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Lexware ist gerade nicht erreichbar." };
  }
}

export async function refreshFromLexwareAction(companyId: number) {
  return lexwareStep(() => refreshCompanyFromLexware(companyId));
}

export async function linkLexwareAction(companyId: number, lexwareId: string) {
  return lexwareStep(() => linkCompanyToLexware(companyId, lexwareId));
}

export async function dismissDuplicateAction(lexwareId: string, companyId: number) {
  return lexwareStep(() => dismissDuplicate(lexwareId, companyId));
}

export async function createInLexwareAction(companyId: number, opts: { customer: boolean; vendor: boolean; person: boolean }) {
  return lexwareStep(() => createInLexware(companyId, opts));
}

export async function searchLexwareAction(query: string): Promise<LexwareHit[] | { error: string }> {
  await getCurrentUser();
  try {
    return await searchLexwareContacts(query);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Lexware ist gerade nicht erreichbar." };
  }
}

// ── Kontakte (Personen) ──────────────────────────────────────────────────────

// Neue Person von der Kontaktliste aus; Firma optional (wählen, neu eintippen oder leer lassen)
export async function createPersonAction(_: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const value = (key: string) => text(form, key)?.trim() || null;
  const firstName = cleanName(value("firstName"));
  const lastName = cleanName(value("lastName"));
  if (!firstName && !lastName) return { error: "Bitte Vor- oder Nachnamen angeben." };
  const companyId = await resolveCompany(form);
  const { personId } = await createContact({
    companyId,
    firstName,
    lastName,
    email: value("email"),
    phone: value("phone"),
    mobile: value("mobile"),
    position: value("position"),
  });
  redirect(`/kontakte/${personId}`);
}

// Person bearbeiten: Name, Handy, Notizen und je Firmenzuordnung Position, Mail, Festnetz, „früher“.
// Bei Lexware-Kontakten führt Lexware Name, Mail und Telefon; diese Felder bleiben dann wie sie sind.
export async function updatePersonAction(personId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const value = (key: string) => text(form, key)?.trim() || null;
  const links = await db.select().from(contacts).where(eq(contacts.personId, personId));
  const lexware = links.some((l) => l.fromLexware);
  const [person] = await db.select().from(people).where(eq(people.id, personId));
  if (!person) return { error: "Kontakt nicht gefunden." };

  const firstName = lexware ? person.firstName : cleanName(value("firstName"));
  const lastName = lexware ? person.lastName : cleanName(value("lastName"));
  if (!firstName && !lastName) return { error: "Bitte Vor- oder Nachnamen angeben." };
  await db.update(people).set({ firstName, lastName, mobile: value("mobile"), notes: value("notes") }).where(eq(people.id, personId));

  for (const l of links) {
    const key = (field: string) => `c${l.id}_${field}`;
    if (!form.has(key("position"))) continue;
    const ended = form.get(key("ended")) === "on";
    await db
      .update(contacts)
      .set({
        position: value(key("position")),
        // „Lexware führt, CRM ergänzt“: fehlt der Wert in Lexware, darf das CRM ihn füllen
        email: l.fromLexware && l.email ? l.email : value(key("email")),
        phone: l.fromLexware && l.phone ? l.phone : value(key("phone")),
        endedAt: ended ? l.endedAt ?? new Date() : null,
      })
      .where(eq(contacts.id, l.id));
  }
  // Name, Telefon und Mail stehen in den Produktionsterminen, in denen die Person Ansprechpartner ist
  await syncPersonOutside(personId);
  refresh();
  return {};
}

// Weitere Firma zuordnen (z. B. nach einem Wechsel oder bei Freien, die für mehrere arbeiten)
export async function addAffiliationAction(personId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const value = (key: string) => text(form, key)?.trim() || null;
  const companyId = await resolveCompany(form);
  if (!companyId) return { error: "Bitte eine Firma auswählen oder neu eingeben." };
  const [existing] = await db.select().from(contacts).where(and(eq(contacts.personId, personId), eq(contacts.companyId, companyId)));
  if (existing) {
    // war „früher“ dort: wieder aktuell
    await db.update(contacts).set({ endedAt: null }).where(eq(contacts.id, existing.id));
  } else {
    // Zuordnung „ohne Firma“ wird zur ersten echten Firma, statt daneben stehen zu bleiben
    const [loose] = await db.select().from(contacts).where(and(eq(contacts.personId, personId), isNull(contacts.companyId)));
    const fields = { companyId, position: value("position"), email: value("email"), phone: value("phone") };
    if (loose) await db.update(contacts).set({ ...fields, email: fields.email ?? loose.email, phone: fields.phone ?? loose.phone }).where(eq(contacts.id, loose.id));
    else await db.insert(contacts).values({ personId, ...fields });
  }
  refresh();
  return {};
}

// Löschen nur ohne Spuren und nicht bei Lexware-Kontakten; sonst bleiben „früher“ oder Zusammenführen
export async function deletePersonAction(personId: number): Promise<FormState> {
  await getCurrentUser();
  const traces = await personTraces(personId);
  if (traces.lexware) return { error: "Dieser Kontakt kommt aus Lexware und kann nur dort entfernt werden." };
  if (traces.count) return { error: "An diesem Kontakt hängen schon Einträge. Bitte zusammenführen oder bei der Firma auf „früher“ setzen." };
  await db.delete(people).where(eq(people.id, personId));
  redirect("/kontakte");
}

export type PersonMatch = { id: number; name: string; firms: string };

// „Gibt es schon“: Personen mit gleichem Namen (für den Vorschlag beim Anlegen). Nur ein Vorschlag, nie automatisch.
export async function findPeopleAction(firstName: string, lastName: string, exceptCompanyId?: number | null): Promise<PersonMatch[]> {
  await getCurrentUser();
  const wanted = { firstName: cleanName(firstName), lastName: cleanName(lastName) };
  if (!wanted.firstName && !wanted.lastName) return [];
  const candidates = await db
    .select()
    .from(people)
    // nur ein Name: in beiden Feldern suchen („Alex“ kann als Vor- oder Nachname stehen)
    .where(
      wanted.firstName && wanted.lastName
        ? eq(people.lastName, wanted.lastName)
        : or(eq(people.firstName, (wanted.firstName ?? wanted.lastName)!), eq(people.lastName, (wanted.firstName ?? wanted.lastName)!)),
    )
    .limit(20);
  const hits = candidates.filter((p) => sameName(p, wanted)).slice(0, 5);
  if (!hits.length) return [];
  const links = await db
    .select({ personId: contacts.personId, companyId: contacts.companyId, name: companies.name, ended: contacts.endedAt })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(inArray(contacts.personId, hits.map((p) => p.id)));
  return hits
    // schon bei dieser Firma: kein Vorschlag, die Person steht ja in der Liste
    .filter((p) => !exceptCompanyId || !links.some((l) => l.personId === p.id && l.companyId === exceptCompanyId && !l.ended))
    .map((p) => ({
      id: p.id,
      name: fullName(p),
      firms: links.filter((l) => l.personId === p.id).map((l) => `${l.name?.trim() ?? "ohne Firma"}${l.ended ? " (früher)" : ""}`).join(", ") || "ohne Firma",
    }));
}

// Zusammenführen: alles von „from“ landet bei „into“, danach ist „from“ weg
export async function mergePeopleAction(fromId: number, intoId: number): Promise<FormState> {
  await getCurrentUser();
  if (fromId === intoId) return { error: "Bitte eine andere Person wählen." };
  await mergePeople(fromId, intoId);
  await syncPersonOutside(intoId);
  redirect(`/kontakte/${intoId}`);
}

// Auswahl im Zusammenführen-Dialog: Personen nach Namen suchen
export async function searchPeopleAction(query: string, exceptId: number): Promise<PersonMatch[]> {
  await getCurrentUser();
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (!words.length) return [];
  const rows = await db
    .select()
    .from(people)
    .where(and(ne(people.id, exceptId), ...words.map((w) => or(like(people.firstName, likeWord(w)), like(people.lastName, likeWord(w))))))
    .limit(8);
  const links = rows.length
    ? await db
        .select({ personId: contacts.personId, name: companies.name })
        .from(contacts)
        .leftJoin(companies, eq(companies.id, contacts.companyId))
        .where(inArray(contacts.personId, rows.map((p) => p.id)))
    : [];
  return rows.map((p) => ({ id: p.id, name: fullName(p), firms: links.filter((l) => l.personId === p.id).map((l) => l.name?.trim() ?? "ohne Firma").join(", ") || "ohne Firma" }));
}

// Einstellungen: eigener Anzeigename für Begrüßung und Seitenleiste
export async function saveDisplayNameAction(_: FormState, form: FormData): Promise<FormState> {
  const user = await getCurrentUser();
  const name = text(form, "name")?.trim() ?? "";
  if (!name) return { error: "Bitte einen Namen angeben." };
  await saveDisplayName(user.email, name);
  refresh();
  return {};
}

// Globale Suche: Firmen, Kontakte und Vorgänge, je höchstens fünf
export async function globalSearchAction(query: string): Promise<SearchResult> {
  await getCurrentUser();
  return searchAll(query.slice(0, 100), 5);
}

// Zuletzt geöffnete Seiten aus dem Browser mit aktuellen Namen
export async function recentPagesAction(paths: string[]): Promise<SearchHit[]> {
  await getCurrentUser();
  return describePaths(paths.filter((p) => typeof p === "string").slice(0, 6));
}

// „Wie lange brauchst du noch?“: neues Ende der Postproduktion
export async function extendPostAction(dealId: number, until: string): Promise<{ error?: string }> {
  await getCurrentUser();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(until))) return { error: "Bitte ein gültiges Datum wählen." };
  if (until < todayIso()) return { error: "Das Datum liegt in der Vergangenheit." };
  await extendPost(dealId, until);
  refresh();
  return {};
}

// Vorschlag aus der Zahlungsmoral übernehmen
export async function setPaymentTermAction(companyId: number, days: number) {
  await getCurrentUser();
  z.number().int().min(0).max(180).parse(days);
  await db.update(companies).set({ paymentTermDays: days }).where(eq(companies.id, companyId));
  await refreshPaymentTasks();
  refresh();
}

// Termine aus Outlook: beim Öffnen der Startseite neu lesen, wenn der letzte Abruf älter als 2 Minuten ist
export async function refreshAppointmentsAction(): Promise<{ changed: boolean; error?: string }> {
  await getCurrentUser();
  if (!(await appointmentsStale())) return { changed: false };
  try {
    return { changed: (await syncAppointments()).changed };
  } catch (e) {
    return { changed: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// Termin ohne Treffer von Hand einer Firma zuordnen (null = Zuordnung lösen)
export async function assignAppointmentAction(eventId: number, companyId: number | null) {
  await getCurrentUser();
  await assignAppointment(eventId, companyId);
  refresh();
}

// „Wie war der Call?“ beantworten: Notiz (optional mit Vorgang), Nachfassen am … oder nichts weiter
export async function reviewAppointmentAction(eventId: number, _: FormState, form: FormData): Promise<FormState> {
  await getCurrentUser();
  const followUp = text(form, "followUp");
  if (followUp && !/^\d{4}-\d{2}-\d{2}$/.test(followUp)) return { error: "Bitte ein gültiges Datum wählen." };
  await reviewAppointment(eventId, { note: text(form, "note") ?? undefined, dealId: Number(text(form, "dealId")) || null, followUp });
  refresh();
  return {};
}

// WhatsApp-Nachricht (iPhone-Kurzbefehl) einer Firma und optional einem laufenden Vorgang zuordnen:
// sie wird ein Zeitleisten-Eintrag „WhatsApp“ zum Zeitpunkt des Teilens; die Nachricht selbst bleibt gespeichert
export async function assignWhatsappAction(messageId: number, companyId: number, dealId: number | null): Promise<{ error?: string; activityId?: number }> {
  await getCurrentUser();
  const [message] = await db.select().from(whatsappMessages).where(eq(whatsappMessages.id, messageId));
  if (!message) return { error: "Nachricht nicht gefunden." };
  if (message.activityId) return { activityId: message.activityId };
  const [company] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId));
  if (!company) return { error: "Bitte eine Firma aus der Liste wählen." };
  const [deal] = dealId ? await db.select({ id: deals.id }).from(deals).where(and(eq(deals.id, dealId), eq(deals.companyId, companyId))) : [];
  const activityId = await db.transaction(async (tx) => {
    const [row] = await tx.insert(activities).values({
      companyId,
      dealId: deal?.id ?? null,
      type: "whatsapp",
      body: message.sender ? `${message.sender}:\n${message.body}` : message.body,
      createdAt: message.sentAt ?? message.receivedAt,
    });
    await tx.update(whatsappMessages).set({ status: "zugeordnet", companyId, activityId: row.insertId }).where(eq(whatsappMessages.id, messageId));
    return row.insertId;
  });
  refresh();
  return { activityId };
}

export async function ignoreWhatsappAction(messageId: number, ignored = true) {
  await getCurrentUser();
  await db
    .update(whatsappMessages)
    .set({ status: ignored ? "ignoriert" : "neu" })
    .where(and(eq(whatsappMessages.id, messageId), isNull(whatsappMessages.activityId)));
  refresh();
}
