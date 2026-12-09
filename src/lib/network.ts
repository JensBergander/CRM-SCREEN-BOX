import "server-only";
import { randomBytes } from "node:crypto";
import { and, count, desc, eq, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { activities, companies, contacts, dealSuppliers, deals, networkMembers, networkProfiles, networkRequests, people } from "@/db/schema";
import { addDaysIso, dateDe, todayIso } from "./format";
import { graphPost, mailboxes } from "./graph";
import { CONSENT_TEXT, ratesOf, serviceName, splitTags, taxMissing, type ProfileData, type Rate } from "./network-fields";
import { compatibleNames, createContact, currentAt, selectContacts } from "./people";
import distances from "./plz-entfernung.json";
import { serviceTagOptions } from "./service-tags";
import { addWorkdays } from "./workdays";

// Freelancer-Netzwerk: persönlicher Link → Formular auf screen-box.de → Profil und Preise beim Lieferanten.
export const LINK_WORKDAYS = 7;
const BASE = (process.env.WEBSITE_URL ?? "https://screen-box.de").replace(/\/$/, "");
export const formUrl = (token: string) => `${BASE}/netzwerk/${token}`;
export const statusUrl = (token: string) => `${BASE}/netzwerk/status/${token}`;
const newToken = () => randomBytes(24).toString("base64url");

// Datum in n Monaten (Tag am Monatsende gekappt)
function addMonths(iso: string, months: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0));
  return `${last.toISOString().slice(0, 8)}${String(Math.min(d, last.getUTCDate())).padStart(2, "0")}`;
}
const monthsAgo = (months: number) => new Date(`${addMonths(todayIso(), -months)}T23:59:59Z`);

const parse = (data: string) => JSON.parse(data) as ProfileData;

// Luftlinie ab Aschaffenburg in km über die Postleitzahl (GeoNames, CC BY 4.0)
export function distanceKm(zip: string | null | undefined, country = "DE"): number | null {
  const table = (distances as Record<string, Record<string, number>>)[country];
  return (zip ? table?.[zip.replace(/\D/g, "")] : null) ?? null;
}

// ---- Link ----

export type NetworkRequest = typeof networkRequests.$inferSelect;
export type RequestState = "offen" | "ausgefuellt" | "abgelaufen" | "gesperrt";
export function requestState(r: NetworkRequest, today = todayIso()): RequestState {
  if (r.blockedAt) return "gesperrt";
  if (r.submittedAt) return "ausgefuellt";
  return r.expiresOn < today ? "abgelaufen" : "offen";
}
const usable = (r: NetworkRequest) => !r.blockedAt && r.expiresOn >= todayIso();

const ofCompany = (companyId: number | null) => (companyId === null ? isNull(networkRequests.companyId) : eq(networkRequests.companyId, companyId));

export async function latestRequest(companyId: number | null): Promise<NetworkRequest | null> {
  const [row] = await db.select().from(networkRequests).where(ofCompany(companyId)).orderBy(desc(networkRequests.id)).limit(1);
  return row ?? null;
}

// Offenen Link wiederverwenden, sonst einen neuen anlegen; ältere Links derselben Firma gelten dann nicht mehr
export async function ensureRequest(companyId: number | null): Promise<NetworkRequest> {
  const existing = await latestRequest(companyId);
  if (existing && !existing.blockedAt && !existing.submittedAt) {
    if (usable(existing)) return existing;
    // ohne Antwort abgelaufen: denselben Link verlängern, damit auch die alte Mail wieder funktioniert
    await extendRequest(existing.id);
    return { ...existing, expiresOn: addWorkdays(todayIso(), LINK_WORKDAYS) };
  }
  await db.update(networkRequests).set({ blockedAt: new Date() }).where(and(ofCompany(companyId), isNull(networkRequests.blockedAt)));
  const [inserted] = await db.insert(networkRequests).values({ companyId, token: newToken(), expiresOn: addWorkdays(todayIso(), LINK_WORKDAYS) });
  const [row] = await db.select().from(networkRequests).where(eq(networkRequests.id, inserted.insertId));
  return row;
}

export async function extendRequest(id: number) {
  await db.update(networkRequests).set({ expiresOn: addWorkdays(todayIso(), LINK_WORKDAYS), blockedAt: null, remindedAt: null }).where(eq(networkRequests.id, id));
}
export async function blockRequest(id: number) {
  await db.update(networkRequests).set({ blockedAt: new Date() }).where(eq(networkRequests.id, id));
}
// verschickt (per Mail oder kopiert); beim zweiten Mal zählt es als Erinnerung
export async function markSent(id: number) {
  const [r] = await db.select().from(networkRequests).where(eq(networkRequests.id, id));
  if (r) await db.update(networkRequests).set(r.sentAt ? { remindedAt: new Date() } : { sentAt: new Date() }).where(eq(networkRequests.id, id));
}

// ---- Mail ----

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const SIGNATURE = `<table style="border-collapse:collapse;margin-top:24px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:#1d1d1f"><tr><td style="border-left:2px solid #e8561f;padding-left:16px">
<b style="font-size:16px">Jens Bergander</b><br><span style="color:#6e6e73">Filmmaker • Fotograf • Cutter</span><br><br>
<b>SCREEN-BOX</b><br><span style="color:#6e6e73">Fotografie und Videoproduktion für Unternehmen</span><br>
<b>T</b> +49 6021 4568400 &nbsp;<b>M</b> +49 151 200 84 374<br>
<a href="https://screen-box.de" style="color:#1d1d1f"><b>screen-box.de</b></a> · <a href="mailto:office@screen-box.de" style="color:#1d1d1f">office@screen-box.de</a><br>Lohrweg 1 · 63741 Aschaffenburg</td></tr></table>`;

// Reiner Text mit anklickbaren Links und Signatur; liegt danach in „Gesendet“
export async function sendNetworkMail(to: string, subject: string, body: string, signature = true) {
  const from = mailboxes()[0];
  if (!from) throw new Error("Es ist kein Postfach eingerichtet (MAIL_MAILBOXES).");
  const html = esc(body).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#0071e3">${u}</a>`).replace(/\r?\n/g, "<br>");
  await graphPost(`/users/${encodeURIComponent(from)}/sendMail`, {
    message: {
      subject,
      body: { contentType: "HTML", content: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1d1d1f">${html}</div>${signature ? SIGNATURE : ""}` },
      toRecipients: [{ emailAddress: { address: to } }],
    },
    saveToSentItems: true,
  });
}

// Kurze Mail an dich (office@), wenn ein Freelancer etwas abschickt. Bewusst ohne Preise und Steuerdaten.
// Scheitert der Versand, bleibt es bei der Karte auf der Startseite; der Freelancer merkt davon nichts.
async function notifyMe(companyId: number, subject: (name: string) => string, lines: string[]) {
  const to = mailboxes()[0];
  if (!to) return;
  try {
    const [c] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId));
    const name = c?.name ?? "Ein Freelancer";
    const link = `${process.env.APP_URL ?? "https://crm.screen-box.de"}/firmen/${companyId}#netzwerk`;
    await sendNetworkMail(to, subject(name), [...lines.filter(Boolean), "", `Zum Profil im CRM:\n${link}`].join("\n"), false);
  } catch (error) {
    console.error("Netzwerk: Benachrichtigung nicht verschickt", error);
  }
}

const longDate = (iso: string) => new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));

// Empfänger und Textvorschlag für „Profil anfragen“, „Erinnern“ und „Preise neu abfragen“
export async function requestDraft(companyId: number, request: NetworkRequest) {
  const [[company], [contact], profile] = await Promise.all([
    db.select({ email: companies.email }).from(companies).where(eq(companies.id, companyId)),
    selectContacts().where(currentAt(companyId)).orderBy(sql`${contacts.email} is null`, contacts.id).limit(1),
    latestProfile(companyId),
  ]);
  const hello = `Hallo${contact?.firstName ? ` ${contact.firstName}` : ""},`;
  const end = `Der Link ist nur für dich und gilt bis ${longDate(request.expiresOn)}. Deine Angaben sehe nur ich, sie werden nicht veröffentlicht.\n\nViele Grüße\nJens`;
  const url = formUrl(request.token);
  const [subject, middle] = request.sentAt
    ? ["Kurze Erinnerung: dein Profil für SCREEN-BOX Freelancer-Netzwerk", `ich würde dich gern in mein Freelancer-Netzwerk aufnehmen, mir fehlen aber noch deine Angaben. Hier ist noch einmal dein Link:\n${url}`]
    : profile?.consentAt
      ? ["Sind deine Preise noch aktuell?", `du bist in meinem Freelancer-Netzwerk, und ich möchte deine Angaben auf den neuesten Stand bringen. Dein Profil ist schon ausgefüllt, schau bitte kurz drüber und ändere, was nicht mehr passt:\n${url}`]
      : [
          "Dein Profil für SCREEN-BOX Freelancer-Netzwerk",
          `ich erweitere gern mein Netzwerk aus guten Freelancern, auf die ich bei passenden Projekten zurückgreifen kann. Ich würde mich freuen, wenn du dabei bist.\n\nTrag hier bitte ein, was du machst, welche Skills du hast und zu welchen Konditionen du Projekte mit mir umsetzen kannst:\n${url}\n\nDas dauert etwa 10 Minuten.`,
        ];
  return { id: request.id, url, to: profile?.data.email ?? contact?.email ?? company?.email ?? "", subject, body: `${hello}\n\n${middle}\n\n${end}`, expires: dateDe(request.expiresOn), reminder: !!request.sentAt };
}

// ---- Profil ----

export type Profile = Omit<typeof networkProfiles.$inferSelect, "data"> & { data: ProfileData };
export async function profileHistory(companyId: number | null): Promise<Profile[]> {
  const rows = await db
    .select()
    .from(networkProfiles)
    .where(companyId === null ? isNull(networkProfiles.companyId) : eq(networkProfiles.companyId, companyId))
    .orderBy(desc(networkProfiles.id));
  return rows.map((r) => ({ ...r, data: parse(r.data) }));
}
export const latestProfile = async (companyId: number | null) => (await profileHistory(companyId))[0] ?? null;

export type Change = { field: "anschrift" | "website" | "mobil" | "email"; label: string; old: string; next: string; contactId?: number; locked?: boolean };

// Schreibweisen zählen nicht als Abweichung: „Berliner Str. 17“ = „Berliner Straße 17“, „www.x.de“ = „https://x.de/“
const plain = (v: string | null | undefined) =>
  (v ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/stra(ß|ss)e|str\./g, "str").replace(/[^\p{L}\p{N}@]/gu, "");
const phone = (v: string | null | undefined) => (v ?? "").replace(/[^\d+]/g, "").replace(/^\+49|^0049/, "0").replace(/^\+43|^0043/, "0");

// Leistungen aus Formular oder Handeingabe werden Kategorien beim Lieferanten. Weg fällt eine nur, wenn der Freelancer sie
// früher selbst gewählt und jetzt abgewählt hat; von dir vergebene bleiben.
async function updateTags(companyId: number, add: string[], drop: string[] = []) {
  const [c] = await db.select({ tags: companies.tags }).from(companies).where(eq(companies.id, companyId));
  if (!c) return;
  const options = await serviceTagOptions();
  const old = splitTags(c.tags);
  const next = new Set([...old.filter((t) => !drop.includes(t)), ...add.filter((k) => options.includes(k))]);
  const list = [...options.filter((o) => next.has(o)), ...[...next].filter((t) => !options.includes(t))];
  while (list.join(", ").length > 255) list.pop(); // Feldlänge in der Datenbank
  const tags = list.join(", ");
  if (tags !== old.join(", ")) await db.update(companies).set({ tags: tags || null }).where(eq(companies.id, companyId));
}

// Leere Stammdaten ergänzen; was abweicht, kommt auf die Liste „Bisher / Neu“. Lexware führt: dort wird nur angezeigt.
async function applyMasterData(companyId: number, d: ProfileData, before: string[]): Promise<Change[]> {
  const [c] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!c) return [];
  const changes: Change[] = [];
  const set: Partial<typeof companies.$inferInsert> = {};

  const address = (a: { street?: string | null; zip?: string | null; city?: string | null }) => [a.street, [a.zip, a.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const next = { street: d.strasse ?? null, zip: d.plz ?? null, city: d.ort ?? null };
  const conflict = (["street", "zip", "city"] as const).some((k) => c[k] && plain(c[k]) !== plain(next[k]));
  const gap = (["street", "zip", "city"] as const).some((k) => !c[k] && next[k]);
  if (conflict || (gap && c.lexwareId)) changes.push({ field: "anschrift", label: "Anschrift", old: address(c), next: address(next), locked: !!c.lexwareId });
  else if (gap) Object.assign(set, { street: c.street ?? next.street, zip: c.zip ?? next.zip, city: c.city ?? next.city });

  if (d.website && !c.website) set.website = d.website.slice(0, 255);
  else if (d.website && plain(d.website) !== plain(c.website)) changes.push({ field: "website", label: "Website", old: c.website!, next: d.website });

  if (Object.keys(set).length) await db.update(companies).set(set).where(eq(companies.id, companyId));

  const chosen = d.leistungen.map((s) => s.key);
  await updateTags(companyId, chosen, before.filter((k) => !chosen.includes(k)));

  // Ansprechpartner: gleiche Mail oder der einzige mit passendem Namen, sonst neue Person
  const named = { firstName: d.vorname ?? null, lastName: d.nachname ?? null };
  const staff = await selectContacts().where(currentAt(companyId));
  const person = staff.find((p) => p.email && p.email.toLowerCase() === d.email && compatibleNames(p, named)) ?? staff.find((p) => compatibleNames(p, named) && (staff.length === 1 || p.lastName));
  if (!person) {
    await createContact({ companyId, ...named, email: d.email, mobile: d.mobil });
    return changes;
  }
  if (!person.mobile && d.mobil && phone(person.phone) !== phone(d.mobil)) await db.update(people).set({ mobile: d.mobil }).where(eq(people.id, person.personId));
  else if (person.mobile && d.mobil && phone(person.mobile) !== phone(d.mobil)) changes.push({ field: "mobil", label: "Handy", old: person.mobile, next: d.mobil, contactId: person.id });
  if (!person.email && d.email) await db.update(contacts).set({ email: d.email }).where(eq(contacts.id, person.id));
  else if (person.email && d.email && person.email.toLowerCase() !== d.email) changes.push({ field: "email", label: "E-Mail", old: person.email, next: d.email, contactId: person.id, locked: person.fromLexware });
  return changes;
}

// „Übernehmen“ (accept) oder „Behalten“ für eine Abweichung
export async function resolveChange(companyId: number, field: Change["field"], accept: boolean) {
  const [member] = await db.select().from(networkMembers).where(eq(networkMembers.companyId, companyId));
  const list = member?.changes ? (JSON.parse(member.changes) as Change[]) : [];
  const change = list.find((c) => c.field === field);
  if (!change) return;
  if (accept && !change.locked) {
    const profile = await latestProfile(companyId);
    if (field === "anschrift" && profile) await db.update(companies).set({ street: profile.data.strasse, zip: profile.data.plz, city: profile.data.ort }).where(and(eq(companies.id, companyId), isNull(companies.lexwareId)));
    if (field === "website") await db.update(companies).set({ website: change.next.slice(0, 255) }).where(eq(companies.id, companyId));
    if (field === "email" && change.contactId) await db.update(contacts).set({ email: change.next }).where(and(eq(contacts.id, change.contactId), eq(contacts.fromLexware, false)));
    if (field === "mobil" && change.contactId) {
      const [c] = await db.select({ personId: contacts.personId }).from(contacts).where(eq(contacts.id, change.contactId));
      if (c) await db.update(people).set({ mobile: change.next }).where(eq(people.id, c.personId));
    }
  }
  const rest = list.filter((c) => c.field !== field);
  await db.update(networkMembers).set({ changes: rest.length ? JSON.stringify(rest) : null }).where(eq(networkMembers.companyId, companyId));
}

async function saveMember(companyId: number, values: Partial<typeof networkMembers.$inferInsert>) {
  await db.insert(networkMembers).values({ companyId, statusToken: newToken(), ...values }).onDuplicateKeyUpdate({ set: values });
  const [row] = await db.select().from(networkMembers).where(eq(networkMembers.companyId, companyId));
  return row;
}

// ---- Schnittstelle für das Formular auf screen-box.de ----

async function byToken(token: string) {
  const [row] = await db.select().from(networkRequests).where(eq(networkRequests.token, token));
  return row ?? null;
}

export async function openForm(token: string) {
  const request = await byToken(token);
  if (!request) return { status: "ungueltig" as const };
  if (!usable(request)) return { status: "abgelaufen" as const };
  const companyId = request.companyId;
  const profile = await latestProfile(companyId);
  let prefill: Partial<ProfileData> = profile?.data ?? {};
  if (companyId !== null && !profile?.consentAt) {
    const [[c], [p]] = await Promise.all([db.select().from(companies).where(eq(companies.id, companyId)), selectContacts().where(currentAt(companyId)).orderBy(contacts.id).limit(1)]);
    const own = [p?.firstName, p?.lastName].filter(Boolean).join(" ");
    const known = { vorname: p?.firstName, nachname: p?.lastName, firma: c && c.name !== own ? c.name : null, email: p?.email ?? c?.email, mobil: p?.mobile, website: c?.website, rechnungName: own || c?.name, strasse: c?.street, plz: c?.zip, ort: c?.city };
    // Kategorien, die der Lieferant schon hat, sind im Formular vorausgewählt
    const options = await serviceTagOptions();
    const listed = profile?.data.leistungen ?? [];
    const leistungen = [...listed, ...splitTags(c?.tags ?? null).filter((t) => options.includes(t) && !listed.some((s) => s.key === t)).map((key) => ({ key, preise: {}, eigene: [] }))];
    prefill = { ...Object.fromEntries(Object.entries(known).filter(([, v]) => v)), ...prefill, leistungen };
  }
  return { status: "ok" as const, expires: request.expiresOn, submitted: !!request.submittedAt, self: companyId === null, consent: CONSENT_TEXT, prefill };
}

export async function submitForm(token: string, data: ProfileData): Promise<{ status: "ok"; statusUrl: string | null } | { status: "abgelaufen" | "ungueltig" }> {
  const request = await byToken(token);
  if (!request) return { status: "ungueltig" };
  if (!usable(request)) return { status: "abgelaufen" };
  const now = new Date();
  const before = request.companyId === null ? null : (await profileHistory(request.companyId)).find((p) => p.requestId);
  const values = { data: JSON.stringify(data), consentAt: now, consentText: CONSENT_TEXT, updatedAt: now };
  await db.insert(networkProfiles).values({ companyId: request.companyId, requestId: request.id, ...values }).onDuplicateKeyUpdate({ set: values });
  await db.update(networkRequests).set({ submittedAt: now }).where(eq(networkRequests.id, request.id));
  const companyId = request.companyId;
  if (companyId === null) return { status: "ok", statusUrl: null };

  const changes = await applyMasterData(companyId, data, before?.data.leistungen.map((s) => s.key) ?? []);
  const member = await saveMember(companyId, {
    unseen: true,
    changes: changes.length ? JSON.stringify(changes) : null,
    refreshOn: addMonths(todayIso(), 12),
    confirmedAt: now,
    archivedAt: null,
    deletionRequestedAt: null,
  });
  if (!request.submittedAt) await db.insert(activities).values({ companyId, dealId: null, type: "notiz", body: "Netzwerk-Profil über den persönlichen Link ausgefüllt" });
  const person = [data.vorname, data.nachname].filter(Boolean).join(" ");
  await notifyMe(companyId, (name) => `${name} hat das Netzwerk-Profil ${request.submittedAt ? "geändert" : "ausgefüllt"}`, [
    person && `Name: ${person}`,
    `Leistungen: ${data.leistungen.map(serviceName).join(", ")}`,
    changes.length ? `Abweichend von den Stammdaten im CRM: ${changes.map((c) => c.label).join(", ")}. Bitte im CRM übernehmen oder behalten.` : "",
  ]);
  return { status: "ok", statusUrl: statusUrl(member.statusToken) };
}

export async function openStatus(token: string) {
  const [m] = await db.select().from(networkMembers).where(eq(networkMembers.statusToken, token));
  if (!m) return { status: "ungueltig" as const };
  const profile = await latestProfile(m.companyId);
  return { status: "ok" as const, vorname: profile?.data.vorname ?? null, archived: !!m.archivedAt, deletion: !!m.deletionRequestedAt };
}

export const STATUS_ACTIONS = ["bleiben", "archivieren", "loeschen"] as const;
export async function answerStatus(token: string, action: (typeof STATUS_ACTIONS)[number]) {
  const [m] = await db.select().from(networkMembers).where(eq(networkMembers.statusToken, token));
  if (!m) return false;
  const now = new Date();
  // Erneutes Klicken auf dasselbe ändert nichts
  if (action === "loeschen" ? m.deletionRequestedAt : action === "archivieren" ? m.archivedAt && !m.deletionRequestedAt : false) return true;
  await db
    .update(networkMembers)
    .set(action === "bleiben" ? { confirmedAt: now, archivedAt: null, deletionRequestedAt: null } : action === "archivieren" ? { archivedAt: now, deletionRequestedAt: null } : { archivedAt: m.archivedAt ?? now, deletionRequestedAt: now })
    .where(eq(networkMembers.companyId, m.companyId));
  const body = { bleiben: "Möchte im Netzwerk bleiben", archivieren: "Hat das Netzwerk-Profil archiviert", loeschen: "Hat die Löschung des Netzwerk-Profils beantragt" }[action];
  await db.insert(activities).values({ companyId: m.companyId, dealId: null, type: "notiz", body });
  if (action === "archivieren") await notifyMe(m.companyId, (name) => `${name} macht im Netzwerk gerade Pause`, ["Das Profil ist archiviert und steht nicht mehr in der Netzwerk-Liste."]);
  if (action === "loeschen") await notifyMe(m.companyId, (name) => `${name} möchte aus dem Netzwerk gelöscht werden`, ["Gelöscht wird erst, wenn du im CRM auf „Profil löschen“ klickst."]);
  return true;
}

// ---- CRM ----

// Von dir eingetragene Preise (z. B. aus einer Mail): neue Fassung, übrige Angaben bleiben
export async function saveManualRates(companyId: number, input: Pick<ProfileData, "leistungen" | "tagStunden" | "preisNotiz">) {
  const current = await latestProfile(companyId);
  const merged: ProfileData = {
    ...current?.data,
    ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
    leistungen: [
      ...(current?.data.leistungen ?? []).filter((s) => !input.leistungen.some((n) => n.key === s.key)),
      ...input.leistungen.map((n) => ({ ...current?.data.leistungen.find((s) => s.key === n.key), ...n })),
    ],
  };
  // eine Einwilligung gilt weiter, die Angaben stammen aber von dir
  await db.insert(networkProfiles).values({ companyId, data: JSON.stringify(merged), consentAt: current?.consentAt ?? null, consentText: current?.consentText ?? null });
  await updateTags(companyId, input.leistungen.map((s) => s.key));
  await saveMember(companyId, { refreshOn: addMonths(todayIso(), 12) });
}

// Falsch eingetragene Leistung samt Preisen und Kategorie herausnehmen; die frühere Fassung bleibt im Verlauf
export async function removeService(companyId: number, key: string) {
  const current = await latestProfile(companyId);
  if (!current?.data.leistungen.some((s) => s.key === key)) return;
  const data = { ...current.data, leistungen: current.data.leistungen.filter((s) => s.key !== key) };
  await db.insert(networkProfiles).values({ companyId, data: JSON.stringify(data), consentAt: current.consentAt, consentText: current.consentText });
  await updateTags(companyId, [], [key]);
}

export async function markSeen(companyId: number) {
  await db.update(networkMembers).set({ unseen: false }).where(eq(networkMembers.companyId, companyId));
}
export async function snoozeRefresh(companyId: number) {
  await db.update(networkMembers).set({ refreshOn: addMonths(todayIso(), 3) }).where(eq(networkMembers.companyId, companyId));
}
export async function setArchived(companyId: number, archived: boolean) {
  await db.update(networkMembers).set({ archivedAt: archived ? new Date() : null }).where(eq(networkMembers.companyId, companyId));
}

// Nur mit deinem Klick: Profil, Preise, Steuerdaten und Links löschen
export async function deleteProfile(companyId: number) {
  await db.transaction(async (tx) => {
    await tx.delete(networkProfiles).where(eq(networkProfiles.companyId, companyId));
    await tx.delete(networkRequests).where(eq(networkRequests.companyId, companyId));
    await tx.delete(networkMembers).where(eq(networkMembers.companyId, companyId));
    await tx.insert(activities).values({ companyId, dealId: null, type: "notiz", body: "Netzwerk-Profil gelöscht (Angaben, Preise, Steuerdaten)" });
  });
}

// Ganz löschen geht nur ohne Projekte und ohne Lexware; sonst bleiben die Stammdaten für die Buchhaltung
export async function canDeleteSupplier(companyId: number) {
  const [c] = await db.select({ lexwareId: companies.lexwareId, kind: companies.kind }).from(companies).where(eq(companies.id, companyId));
  const [[d], [s]] = await Promise.all([
    db.select({ n: count() }).from(deals).where(sql`${deals.companyId} = ${companyId} or ${deals.billingCompanyId} = ${companyId} or ${deals.competitorId} = ${companyId}`),
    db.select({ n: count() }).from(dealSuppliers).where(eq(dealSuppliers.companyId, companyId)),
  ]);
  return !!c && c.kind === "lieferant" && !c.lexwareId && d.n === 0 && s.n === 0;
}
export async function deleteSupplier(companyId: number) {
  if (!(await canDeleteSupplier(companyId))) throw new Error("Der Lieferant hat Projekte oder ist in Lexware und kann nicht gelöscht werden.");
  await db.transaction(async (tx) => {
    const staff = await tx.select({ personId: contacts.personId }).from(contacts).where(eq(contacts.companyId, companyId));
    const ids = staff.map((s) => s.personId);
    const elsewhere = ids.length
      ? await tx.select({ personId: contacts.personId }).from(contacts).where(and(inArray(contacts.personId, ids), ne(contacts.companyId, companyId)))
      : [];
    const only = ids.filter((id) => !elsewhere.some((e) => e.personId === id));
    if (only.length) await tx.delete(people).where(inArray(people.id, only));
    await tx.delete(companies).where(eq(companies.id, companyId));
  });
}

export async function networkCard(companyId: number) {
  const [history, request, [member], deletable] = await Promise.all([
    profileHistory(companyId),
    latestRequest(companyId),
    db.select().from(networkMembers).where(eq(networkMembers.companyId, companyId)),
    canDeleteSupplier(companyId),
  ]);
  return { history, request, member: member ?? null, changes: member?.changes ? (JSON.parse(member.changes) as Change[]) : [], deletable };
}

// Preise und fehlende Steuernummer je Lieferant, für die Lieferanten im Vorgang
export type SupplierRates = { companyId: number; name: string; rates: Rate[]; taxMissing: boolean };
export async function supplierRates(): Promise<SupplierRates[]> {
  const rows = await newestProfiles();
  return rows.filter((r) => r.companyId !== null).map((r) => ({ companyId: r.companyId!, name: r.name!, rates: ratesOf(r.data), taxMissing: taxMissing(r.data) }));
}

// Neueste Fassung je Firma; companyId null = dein eigenes Profil
async function newestProfiles() {
  const rows = await db
    .select({ companyId: networkProfiles.companyId, name: companies.name, data: networkProfiles.data, consentAt: networkProfiles.consentAt, updatedAt: networkProfiles.updatedAt })
    .from(networkProfiles)
    .leftJoin(companies, eq(companies.id, networkProfiles.companyId))
    .where(inArray(networkProfiles.id, db.select({ id: sql<number>`max(${networkProfiles.id})` }).from(networkProfiles).groupBy(networkProfiles.companyId)));
  return rows.map((r) => ({ ...r, data: parse(r.data) }));
}

// Alles für die Ansicht „Netzwerk“: Profile, offene Anfragen, Stand
export type NetworkEntry = { profile?: Awaited<ReturnType<typeof newestProfiles>>[number]; archived: boolean; request?: NetworkRequest };
export type NetworkOverview = Awaited<ReturnType<typeof networkOverview>>;
export async function networkOverview() {
  const [profiles, members, requests] = await Promise.all([newestProfiles(), db.select().from(networkMembers), db.select().from(networkRequests).where(isNotNull(networkRequests.companyId)).orderBy(networkRequests.id)]);
  const byCompany = new Map<number, NetworkEntry>();
  const entry = (id: number) => byCompany.get(id) ?? byCompany.set(id, { archived: false }).get(id)!;
  for (const p of profiles) if (p.companyId !== null) entry(p.companyId).profile = p;
  for (const r of requests) if (requestState(r) === "offen") entry(r.companyId!).request = r;
  for (const m of members) if (byCompany.has(m.companyId)) entry(m.companyId).archived = !!m.archivedAt;
  return { byCompany, self: profiles.find((p) => p.companyId === null) ?? null };
}

// Karte „Netzwerk“ auf der Startseite
export async function networkTodos() {
  const today = todayIso();
  const [members, expiring] = await Promise.all([
    db.select({ m: networkMembers, name: companies.name }).from(networkMembers).innerJoin(companies, eq(companies.id, networkMembers.companyId)),
    db
      .select({ r: networkRequests, name: companies.name })
      .from(networkRequests)
      .innerJoin(companies, eq(companies.id, networkRequests.companyId))
      .where(and(isNotNull(networkRequests.sentAt), isNull(networkRequests.remindedAt), isNull(networkRequests.submittedAt), isNull(networkRequests.blockedAt), lte(networkRequests.expiresOn, addWorkdays(today, 2)))),
  ]);
  const open = new Set((await db.select({ id: networkRequests.companyId }).from(networkRequests).where(and(isNull(networkRequests.submittedAt), isNull(networkRequests.blockedAt), sql`${networkRequests.expiresOn} >= ${today}`))).map((r) => r.id));
  type Todo = { companyId: number; name: string; kind: "loeschen" | "neu" | "abweichung" | "erinnern" | "auffrischen"; text: string };
  const todos: Todo[] = [];
  for (const { m, name } of members) {
    const item = (kind: Todo["kind"], text: string) => todos.push({ companyId: m.companyId, name, kind, text });
    const changes = m.changes ? (JSON.parse(m.changes) as Change[]).length : 0;
    if (m.deletionRequestedAt) item("loeschen", "möchte, dass du das Profil löschst");
    else if (m.unseen) item("neu", `hat das Profil ausgefüllt${changes ? `, ${changes} ${changes === 1 ? "Angabe weicht" : "Angaben weichen"} ab` : ""}`);
    else if (changes) item("abweichung", `${changes} ${changes === 1 ? "Angabe weicht" : "Angaben weichen"} von den Stammdaten ab`);
    else if (!m.archivedAt && m.refreshOn && m.refreshOn <= today && !open.has(m.companyId)) item("auffrischen", "Preise sind älter als 12 Monate");
  }
  // abgelaufene Links noch eine Woche zeigen, danach stehen sie nur noch beim Lieferanten
  for (const { r, name } of expiring) {
    if (r.expiresOn < addDaysIso(today, -7)) continue;
    todos.push({ companyId: r.companyId!, name, kind: "erinnern", text: r.expiresOn < today ? `hat nicht geantwortet, Link ist am ${dateDe(r.expiresOn)} abgelaufen` : `hat noch nicht geantwortet, Link gilt bis ${dateDe(r.expiresOn)}` });
  }
  const order: Todo["kind"][] = ["loeschen", "neu", "abweichung", "erinnern", "auffrischen"];
  return todos.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

// Nach 24 Monaten einmal fragen: bleiben, archivieren oder löschen? Ohne Antwort passiert nichts,
// frühestens nach weiteren 24 Monaten kommt die Frage wieder.
export async function sendCheckMails(): Promise<string> {
  const limit = monthsAgo(24);
  const due = await db
    .select()
    .from(networkMembers)
    .where(and(isNull(networkMembers.archivedAt), isNull(networkMembers.deletionRequestedAt), lte(networkMembers.confirmedAt, limit), sql`(${networkMembers.checkSentAt} is null or ${networkMembers.checkSentAt} <= ${limit})`))
    .limit(10);
  let sent = 0;
  for (const m of due) {
    const profile = await latestProfile(m.companyId);
    if (!profile?.data.email || !profile.consentAt) continue;
    // erst vermerken, dann senden: lieber einmal keine Mail als alle 15 Minuten dieselbe
    await db.update(networkMembers).set({ checkSentAt: new Date() }).where(eq(networkMembers.companyId, m.companyId));
    try {
      await sendNetworkMail(
        profile.data.email,
        "Bleiben wir vernetzt?",
        `Hallo ${profile.data.vorname ?? ""},\n\nbleiben wir vernetzt? Du hast mir vor einer Weile deine Angaben für mein Freelancer-Netzwerk geschickt, und es kommen immer mal wieder spannende Foto- und Videoprojekte rein.\n\nÜber diesen Link sagst du mir kurz, ob du dabei bleibst, gerade Pause machst oder ich dein Profil löschen soll:\n${statusUrl(m.statusToken)}\n\nWenn du nichts machst, bleibt alles, wie es ist. Lass aber gern mal wieder was von dir hören.\n\nViele Grüße\nJens`.replace("Hallo ,", "Hallo,"),
      );
      sent++;
    } catch (e) {
      await db.update(networkMembers).set({ checkSentAt: m.checkSentAt }).where(eq(networkMembers.companyId, m.companyId));
      throw e;
    }
  }
  return `${sent} gesendet`;
}
