import "server-only";
import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { companies, contacts, deals, productionDays } from "@/db/schema";
import { selectContacts } from "./people";
import { graphSend, mailboxes } from "./graph";
import { CONFIRMED } from "./website";
import { HOME } from "./home";

// Produktionstermine eines Vorgangs im Kalender von office@ abbilden. Das CRM führt:
// Änderungen in Outlook werden nicht zurückgelesen, sondern beim nächsten Abgleich überschrieben.
const TZ = "W. Europe Standard Time";

function minutes(time: string) {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

// Erinnerung am Vortag um 18 Uhr
function reminderMinutes(startTime: string) {
  return 24 * 60 - 18 * 60 + minutes(startTime);
}

const crmLink = (dealId: number) => `${process.env.APP_URL ?? "https://crm.screen-box.de"}/vorgaenge/${dealId}`;

type Context = {
  deal: typeof deals.$inferSelect;
  companyName: string;
  contact: { name: string; phone: string | null; email: string | null } | null;
};

// Mit Koordinaten zeigen Outlook und iPhone eine Karte und starten die Navigation.
// Nachbearbeitung: immer das Homeoffice, damit im geteilten Kalender klar ist, dass Jens zu Hause arbeitet.
function eventLocation(deal: typeof deals.$inferSelect) {
  if (deal.art === "nachbearbeitung") {
    return {
      displayName: HOME.label,
      locationType: "default",
      address: { street: HOME.street, postalCode: HOME.zip, city: HOME.city, countryOrRegion: HOME.country },
    };
  }
  if (!deal.location) return undefined;
  if (deal.locationLat === null || deal.locationLng === null) return { displayName: deal.location };
  return {
    displayName: deal.location,
    locationType: "default",
    address: {
      street: deal.locationStreet ?? "",
      postalCode: deal.locationZip ?? "",
      city: deal.locationCity ?? "",
      countryOrRegion: deal.locationCountry ?? "",
    },
    coordinates: { latitude: deal.locationLat, longitude: deal.locationLng },
  };
}

// Reiner Text mit Leerzeilen und ausgeschriebenen Links: Outlook, Apple Kalender und iPhone
// zeigen das gleich an (Apple setzt bei HTML-Links die ganze Adresse hinter den Linktext)
function eventBody(ctx: Context, start: string, end: string, startTime: string) {
  const { deal } = ctx;
  const confirmed = CONFIRMED.includes(deal.stage);
  const home = deal.art === "nachbearbeitung";
  // Link zuerst: Outlook liefert beim Lesen nur die ersten 255 Zeichen
  const blocks = [
    `Vorgang im CRM: ${crmLink(deal.id)}`,
    deal.number && `Projekt ${deal.number}`,
    home && ["Nachbearbeitung im Homeoffice", HOME.label],
    !home &&
      deal.location &&
      ["Drehort", deal.location, deal.locationLat !== null && deal.locationLng !== null && `Route: https://maps.google.com/?q=${deal.locationLat.toFixed(6)},${deal.locationLng.toFixed(6)}`],
    ctx.contact && ["Ansprechpartner", ctx.contact.name, ctx.contact.phone && `Telefon ${ctx.contact.phone}`, ctx.contact.email],
    deal.notes && ["Notiz", deal.notes],
    "Bitte Termine im CRM ändern, nicht hier. Änderungen im Kalender werden überschrieben.",
  ]
    .filter(Boolean)
    .map((b) => (Array.isArray(b) ? b.filter(Boolean).join("\n") : b));
  return {
    // Bis zur Beauftragung nur reserviert
    subject: `${home ? "Nachbearbeitung" : "Produktion"}: ${deal.title} · ${ctx.companyName}${confirmed ? "" : " (unbestätigt)"}`,
    body: { contentType: "text", content: blocks.join("\n\n") },
    start: { dateTime: start, timeZone: TZ },
    end: { dateTime: end, timeZone: TZ },
    location: eventLocation(deal),
    showAs: confirmed ? "busy" : "tentative",
    isReminderOn: true,
    // zu Hause reicht eine halbe Stunde vorher, für Produktionen am Vorabend
    reminderMinutesBeforeStart: home ? 30 : reminderMinutes(startTime),
  };
}

async function upsertEvent(mailbox: string, eventId: string | null, payload: object): Promise<string> {
  const base = `/users/${encodeURIComponent(mailbox)}/events`;
  if (eventId) {
    try {
      await graphSend("PATCH", `${base}/${encodeURIComponent(eventId)}`, payload);
      return eventId;
    } catch (e) {
      // in Outlook gelöscht: neu anlegen
      if (!(e instanceof Error && e.message.includes("not found"))) throw e;
    }
  }
  const created = await graphSend<{ id: string }>("POST", base, payload);
  return created!.id;
}

async function deleteEvent(mailbox: string, eventId: string | null) {
  if (eventId) await graphSend("DELETE", `/users/${encodeURIComponent(mailbox)}/events/${encodeURIComponent(eventId)}`);
}

// Kalender eines Vorgangs auf den Stand im CRM bringen; Fehler werden am Vorgang vermerkt und später erneut versucht
export async function syncDealCalendar(dealId: number): Promise<void> {
  const mailbox = mailboxes()[0];
  if (!mailbox) return;
  const [row] = await db
    .select({ deal: deals, companyName: companies.name })
    .from(deals)
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .where(eq(deals.id, dealId));
  if (!row) return;
  const days = await db.select().from(productionDays).where(eq(productionDays.dealId, dealId)).orderBy(asc(productionDays.day), asc(productionDays.startTime));
  const [contact] = row.deal.contactId ? await selectContacts().where(eq(contacts.id, row.deal.contactId)) : [];
  const ctx: Context = {
    deal: row.deal,
    companyName: row.companyName,
    contact: contact ? { name: [contact.firstName, contact.lastName].filter(Boolean).join(" "), phone: contact.mobile ?? contact.phone, email: contact.email } : null,
  };

  try {
    const active = row.deal.stage !== "verloren" && days.length > 0;
    // „Durchgehend blocken“ gibt es nur für Produktionen
    const continuous = row.deal.blockContinuous && row.deal.art === "produktion";
    if (!active || continuous) {
      for (const d of days) {
        await deleteEvent(mailbox, d.eventId);
        if (d.eventId) await db.update(productionDays).set({ eventId: null }).where(eq(productionDays.id, d.id));
      }
    }
    if (!active) {
      await deleteEvent(mailbox, row.deal.calendarEventId);
      await db.update(deals).set({ calendarEventId: null, calendarError: null }).where(eq(deals.id, dealId));
      return;
    }
    if (continuous) {
      const first = days[0];
      const last = days[days.length - 1];
      const id = await upsertEvent(
        mailbox,
        row.deal.calendarEventId,
        eventBody(ctx, `${first.day}T${first.startTime}:00`, `${last.day}T${last.endTime}:00`, first.startTime),
      );
      await db.update(deals).set({ calendarEventId: id, calendarError: null }).where(eq(deals.id, dealId));
      return;
    }
    await deleteEvent(mailbox, row.deal.calendarEventId);
    for (const d of days) {
      const id = await upsertEvent(mailbox, d.eventId, eventBody(ctx, `${d.day}T${d.startTime}:00`, `${d.day}T${d.endTime}:00`, d.startTime));
      if (id !== d.eventId) await db.update(productionDays).set({ eventId: id }).where(eq(productionDays.id, d.id));
    }
    await db.update(deals).set({ calendarEventId: null, calendarError: null }).where(eq(deals.id, dealId));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`Kalenderabgleich für Vorgang ${dealId} fehlgeschlagen:`, e);
    await db.update(deals).set({ calendarError: message.slice(0, 1000) }).where(eq(deals.id, dealId));
  }
}

// Firmenname steht im Betreff: nach einer Umbenennung alle Vorgänge der Firma mit Produktionstagen neu abgleichen
export async function syncCompanyCalendars(companyId: number): Promise<void> {
  if (!mailboxes()[0]) return;
  const rows = await db
    .selectDistinct({ id: deals.id })
    .from(deals)
    .innerJoin(productionDays, eq(productionDays.dealId, deals.id))
    .where(and(eq(deals.companyId, companyId), ne(deals.stage, "verloren")));
  for (const r of rows) {
    try {
      await syncDealCalendar(r.id);
    } catch (e) {
      console.error(`Kalenderabgleich für Vorgang ${r.id} fehlgeschlagen:`, e);
    }
  }
}

// Name, Telefon und Mail des Ansprechpartners stehen im Termintext: nach einer Änderung an der Person
// alle Vorgänge neu abgleichen, in denen sie (über eine ihrer Firmenzuordnungen) Ansprechpartner ist
export async function syncPersonCalendars(personId: number): Promise<void> {
  if (!mailboxes()[0]) return;
  const links = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.personId, personId));
  if (!links.length) return;
  const rows = await db
    .selectDistinct({ id: deals.id })
    .from(deals)
    .innerJoin(productionDays, eq(productionDays.dealId, deals.id))
    .where(and(inArray(deals.contactId, links.map((l) => l.id)), ne(deals.stage, "verloren")));
  for (const r of rows) {
    try {
      await syncDealCalendar(r.id);
    } catch (e) {
      console.error(`Kalenderabgleich für Vorgang ${r.id} fehlgeschlagen:`, e);
    }
  }
}

// Termine eines Vorgangs löschen, bevor er selbst gelöscht wird
export async function deleteDealEvents(dealId: number) {
  const mailbox = mailboxes()[0];
  if (!mailbox) return;
  const [deal] = await db.select({ eventId: deals.calendarEventId }).from(deals).where(eq(deals.id, dealId));
  const days = await db.select({ eventId: productionDays.eventId }).from(productionDays).where(eq(productionDays.dealId, dealId));
  for (const id of [deal?.eventId ?? null, ...days.map((d) => d.eventId)]) {
    try {
      await deleteEvent(mailbox, id);
    } catch (e) {
      console.error("Kalendertermin konnte nicht gelöscht werden:", e);
    }
  }
}

// Für den Cronjob: Vorgänge mit fehlgeschlagenem Abgleich erneut versuchen
export async function retryCalendarSync(): Promise<number> {
  const failed = await db.select({ id: deals.id }).from(deals).where(isNotNull(deals.calendarError)).limit(10);
  for (const d of failed) await syncDealCalendar(d.id);
  return failed.length;
}
