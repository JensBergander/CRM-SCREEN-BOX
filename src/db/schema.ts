import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  date,
  decimal,
  double,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

// MEDIUMBLOB (bis 16 MB) für PDF-Dateien
const customBlob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "mediumblob",
});

export const STAGES = [
  "anfrage",
  "angebot",
  "beauftragt",
  // nach dem ersten Drehtag bzw. ab Beginn der Postproduktion (automatisch), sonst von Hand
  "bearbeitung",
  "erledigt",
  "rechnung",
  "bezahlt",
  "verloren",
] as const;
export type Stage = (typeof STAGES)[number];

export const LOST_REASONS = [
  "preis",
  "vergleichsangebot",
  "timing",
  "wettbewerber",
  "keine_rueckmeldung",
  "sonstiges",
] as const;
export type LostReason = (typeof LOST_REASONS)[number];

export const COMPANY_KINDS = ["kunde", "lieferant", "wettbewerber"] as const;
export type CompanyKind = (typeof COMPANY_KINDS)[number];

// „jahrestermin“: Erinnerung an ein wiederkehrendes Projekt (Vorjahrestermin minus 3 Monate)
// „produktion“: Nachfassen nach einem Produktionstermin („Wie war es?“), entfällt ab „Erledigt“
// Art eines Vorgangs: Produktion vor Ort (mit anschließender Nachbearbeitung) oder nur Nachbearbeitung zu Hause
// (Material kommt vom Kunden). Bei „nachbearbeitung“ sind die Tage in production_days Arbeitszeiten im Homeoffice.
export const DEAL_ARTEN = ["produktion", "nachbearbeitung"] as const;
export type DealArt = (typeof DEAL_ARTEN)[number];
export const TASK_KINDS = ["nachfassen", "rechnung", "zahlung", "jahrestermin", "produktion", "lexware_ablehnen"] as const;
// „termin“: vergangener Termin aus dem Outlook-Kalender (mit Firma), darunter deine Notiz dazu
// „whatsapp“: per iPhone-Kurzbefehl geteilte WhatsApp-Nachricht, einer Firma zugeordnet
export const ACTIVITY_TYPES = ["notiz", "anruf", "phase", "mail", "termin", "whatsapp"] as const;

const timestamps = {
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at")
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`)
    .$onUpdate(() => new Date()),
};

export const companies = mysqlTable(
  "companies",
  {
    id: int("id").autoincrement().primaryKey(),
    name: varchar("name", { length: 255 }).notNull(),
    // Kunde, Lieferant (alle, die dir Rechnungen schreiben: Verleih, Druck, Sprecher, Übersetzer usw.) oder Wettbewerber
    kind: mysqlEnum("kind", COMPANY_KINDS).notNull().default("kunde"),
    // eigene Einschätzung 0–5 Sterne (0 = keine Angebote mehr); leer = Vorschlag der App gilt
    rating: int("rating"),
    ratingNote: text("rating_note"),
    // Kategorien bei Lieferanten, kommagetrennt, z. B. „Sprecher, Übersetzer“
    tags: varchar("tags", { length: 255 }),
    // Name des Ordners auf der Festplatte, z. B. EUROWINGS für Eurowings GmbH
    folderName: varchar("folder_name", { length: 120 }),
    lexwareId: varchar("lexware_id", { length: 64 }).unique(),
    // in Lexware archiviert oder dort nicht mehr vorhanden; bleibt im CRM, rutscht in Listen nach unten
    lexwareArchived: boolean("lexware_archived").notNull().default(false),
    customerNumber: varchar("customer_number", { length: 32 }),
    supplierNumber: varchar("supplier_number", { length: 32 }),
    street: varchar("street", { length: 255 }),
    zip: varchar("zip", { length: 16 }),
    city: varchar("city", { length: 120 }),
    website: varchar("website", { length: 255 }),
    phone: varchar("phone", { length: 64 }),
    email: varchar("email", { length: 255 }),
    emailDomain: varchar("email_domain", { length: 120 }),
    industry: varchar("industry", { length: 120 }),
    // Erfahrungswert: nach wie vielen Tagen die Firma üblicherweise zahlt. Die Fälligkeit aus Lexware bleibt maßgeblich;
    // weicht die Rechnung ab, gibt es einen Hinweis und „Zahlung prüfen“ richtet sich nach dem späteren Datum.
    paymentTermDays: int("payment_term_days"),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [index("companies_name_idx").on(t.name), index("companies_domain_idx").on(t.emailDomain)],
);

// Eine Person; sie kann bei mehreren Firmen sein (siehe contacts). Ein Name reicht: Vor- oder Nachname.
export const people = mysqlTable(
  "people",
  {
    id: int("id").autoincrement().primaryKey(),
    firstName: varchar("first_name", { length: 120 }),
    lastName: varchar("last_name", { length: 120 }),
    mobile: varchar("mobile", { length: 64 }),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [index("people_last_name_idx").on(t.lastName)],
);

// Zuordnung einer Person zu einer Firma (oder ohne Firma): Position, Firmen-Mail, Festnetz.
// Vorgänge und Mails verweisen auf diese Zuordnung, Notizen und Aufgaben auf die Person.
export const contacts = mysqlTable(
  "contacts",
  {
    id: int("id").autoincrement().primaryKey(),
    personId: int("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    companyId: int("company_id").references(() => companies.id, { onDelete: "set null" }),
    email: varchar("email", { length: 255 }),
    phone: varchar("phone", { length: 64 }),
    position: varchar("position", { length: 120 }),
    // Ansprechpartner aus Lexware: Name, Mail und Telefon kommen beim Abgleich von dort
    fromLexware: boolean("from_lexware").notNull().default(false),
    // „früher“: arbeitet nicht mehr dort; bleibt mit Historie, aber nicht mehr im Telefonmenü der Firma
    endedAt: timestamp("ended_at"),
    ...timestamps,
  },
  (t) => [index("contacts_company_idx").on(t.companyId), index("contacts_email_idx").on(t.email), index("contacts_person_idx").on(t.personId)],
);

export const deals = mysqlTable(
  "deals",
  {
    id: int("id").autoincrement().primaryKey(),
    // JJJJ-NNN, vergeben beim Wechsel auf „Beauftragt“
    number: varchar("number", { length: 16 }).unique(),
    companyId: int("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    contactId: int("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    // Rechnung geht an eine andere Firma als den Endkunden (z. B. als Subunternehmer einer Agentur):
    // Lexware-Abgleich, Zahlungsziel und Zahlungsmoral laufen dann über diese Firma
    billingCompanyId: int("billing_company_id").references(() => companies.id, { onDelete: "set null" }),
    title: varchar("title", { length: 255 }).notNull(),
    stage: mysqlEnum("stage", STAGES).notNull().default("anfrage"),
    art: mysqlEnum("art", DEAL_ARTEN).notNull().default("produktion"),
    amountNet: decimal("amount_net", { precision: 12, scale: 2 }),
    projectDate: date("project_date", { mode: "string" }),
    offerNumber: varchar("offer_number", { length: 64 }),
    invoiceNumber: varchar("invoice_number", { length: 64 }),
    compareOnly: boolean("compare_only").notNull().default(false),
    quick: boolean("quick").notNull().default(false),
    // automatisch aus einem Lexware-Beleg ohne Vorgang angelegt
    fromLexware: boolean("from_lexware").notNull().default(false),
    // ID eines Angebotsentwurfs, den das CRM in Lexware angelegt hat; wird nach dem Abschließen verknüpft
    lexwareDraftId: varchar("lexware_draft_id", { length: 64 }),
    lostReason: mysqlEnum("lost_reason", LOST_REASONS),
    // wer den Auftrag stattdessen bekommen hat (Firma der Art „wettbewerber“)
    competitorId: int("competitor_id"),
    // Planung: Drehort, Postproduktion (nur Daten), Produktion durchgehend im Kalender blocken
    location: varchar("location", { length: 500 }),
    // gesetzt, wenn der Drehort aus der Adresssuche gewählt wurde: Karte und Navigation im Kalender
    locationStreet: varchar("location_street", { length: 255 }),
    locationZip: varchar("location_zip", { length: 16 }),
    locationCity: varchar("location_city", { length: 120 }),
    locationCountry: varchar("location_country", { length: 2 }),
    locationLat: double("location_lat"),
    locationLng: double("location_lng"),
    postStart: date("post_start", { mode: "string" }),
    postEnd: date("post_end", { mode: "string" }),
    // erster geplanter Zieltag der Postproduktion (vor Verlängerungen) und Tag, an dem sie tatsächlich fertig war:
    // daraus die Schätzgenauigkeit
    postEndPlanned: date("post_end_planned", { mode: "string" }),
    postFinished: date("post_finished", { mode: "string" }),
    // einmaliges Projekt: keine Jahres-Erinnerung
    oneOff: boolean("one_off").notNull().default(true),
    blockContinuous: boolean("block_continuous").notNull().default(false),
    // ein durchgehender Kalendertermin (bei blockContinuous)
    calendarEventId: varchar("calendar_event_id", { length: 255 }),
    calendarError: text("calendar_error"),
    // Event auf screen-box.de/admin/events (ab „Beauftragt“); Name und „öffentlich“ wie zuletzt gesendet,
    // damit Änderungen auf der Website erkannt und nicht überschrieben werden
    websiteEventId: int("website_event_id"),
    websiteName: varchar("website_name", { length: 255 }),
    websitePublic: boolean("website_public").notNull().default(false),
    websitePublicSent: boolean("website_public_sent"),
    // „Nein, eigenes Event“ auf die Rückfrage nach einem zeitgleichen Event
    websiteOwn: boolean("website_own").notNull().default(false),
    // zeitgleiche Events auf der Website, die nicht aus dem CRM stammen (JSON), bis zur Antwort
    websiteCandidates: text("website_candidates"),
    // Titelbild des Events (Pfad auf screen-box.de), beim Abgleich von der Website übernommen
    websiteImage: varchar("website_image", { length: 512 }),
    websiteNotice: varchar("website_notice", { length: 500 }),
    websiteError: text("website_error"),
    lostNote: text("lost_note"),
    notes: text("notes"),
    stageChangedAt: timestamp("stage_changed_at").notNull().defaultNow(),
    // Angebot nachgefasst: erst ab diesem Tag wieder unter „Angebote nachfassen“ (sonst 10 Tage nach Versand)
    followUpDate: date("follow_up_date", { mode: "string" }),
    ...timestamps,
  },
  (t) => [index("deals_company_idx").on(t.companyId), index("deals_stage_idx").on(t.stage)],
);

// Firma, an die die Rechnung geht: „Rechnung an“, sonst die Firma des Vorgangs
export const dealPayerId = sql<number>`coalesce(${deals.billingCompanyId}, ${deals.companyId})`;

// Lieferanten eines Vorgangs (z. B. Technikverleih), von Hand oder über eine zugeordnete Mail
export const dealSuppliers = mysqlTable(
  "deal_suppliers",
  {
    id: int("id").autoincrement().primaryKey(),
    dealId: int("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    companyId: int("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    note: varchar("note", { length: 255 }),
    costNet: decimal("cost_net", { precision: 12, scale: 2 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("deal_suppliers_unique").on(t.dealId, t.companyId), index("deal_suppliers_company_idx").on(t.companyId)],
);

// Freelancer-Netzwerk: persönlicher Link zum Profilformular auf screen-box.de/netzwerk/<token>.
// Ohne Firma = dein eigenes Profil (Zeile „Du selbst“ im Preisvergleich).
export const networkRequests = mysqlTable(
  "network_requests",
  {
    id: int("id").autoincrement().primaryKey(),
    companyId: int("company_id").references(() => companies.id, { onDelete: "cascade" }),
    token: varchar("token", { length: 64 }).notNull().unique(),
    // letzter gültiger Tag (Berlin)
    expiresOn: date("expires_on", { mode: "string" }).notNull(),
    sentAt: timestamp("sent_at"),
    remindedAt: timestamp("reminded_at"),
    submittedAt: timestamp("submitted_at"),
    blockedAt: timestamp("blocked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("network_requests_company_idx").on(t.companyId)],
);

// Ausgefülltes Profil. Jede neue Abfrage legt eine neue Fassung an, damit frühere Preise sichtbar bleiben;
// Korrekturen über denselben Link ändern dieselbe Fassung. Es gilt immer die neueste.
export const networkProfiles = mysqlTable(
  "network_profiles",
  {
    id: int("id").autoincrement().primaryKey(),
    companyId: int("company_id").references(() => companies.id, { onDelete: "cascade" }),
    // leer = von dir eingetragen, z. B. Preise aus einer Mail
    requestId: int("request_id").unique().references(() => networkRequests.id, { onDelete: "set null" }),
    // Angaben als JSON, Aufbau: ProfileData in src/lib/network-fields.ts
    data: text("data").notNull(),
    // Einwilligung: Zeitpunkt und genauer Wortlaut des Häkchens
    consentAt: timestamp("consent_at"),
    consentText: text("consent_text"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("network_profiles_company_idx").on(t.companyId)],
);

// Stand eines Lieferanten im Netzwerk. Gelöscht wird nie automatisch.
export const networkMembers = mysqlTable("network_members", {
  companyId: int("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  // Link, über den jemand bleiben, sich archivieren oder die Löschung beantragen kann
  statusToken: varchar("status_token", { length: 64 }).notNull().unique(),
  // neues oder geändertes Profil, das du noch nicht als gesehen markiert hast
  unseen: boolean("unseen").notNull().default(false),
  // Abweichungen zu den Stammdaten als JSON, warten auf „Übernehmen“ oder „Behalten“
  changes: text("changes"),
  // ab hier schlägt das CRM vor, die Preise neu abzufragen (12 Monate)
  refreshOn: date("refresh_on", { mode: "string" }),
  // zuletzt bestätigt (ausgefüllt oder „Ich bleibe dabei“); 24 Monate später fragt eine Mail nach
  confirmedAt: timestamp("confirmed_at"),
  checkSentAt: timestamp("check_sent_at"),
  archivedAt: timestamp("archived_at"),
  deletionRequestedAt: timestamp("deletion_requested_at"),
});

// Produktionstage eines Vorgangs; jeder Tag hat (ohne „durchgehend blocken“) seinen eigenen Kalendertermin
export const productionDays = mysqlTable(
  "production_days",
  {
    id: int("id").autoincrement().primaryKey(),
    dealId: int("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    startTime: varchar("start_time", { length: 5 }).notNull(),
    endTime: varchar("end_time", { length: 5 }).notNull(),
    eventId: varchar("event_id", { length: 255 }),
  },
  (t) => [index("production_days_deal_idx").on(t.dealId), index("production_days_day_idx").on(t.day)],
);

export const tasks = mysqlTable(
  "tasks",
  {
    id: int("id").autoincrement().primaryKey(),
    title: varchar("title", { length: 255 }).notNull(),
    // weitere Infos (z. B. Text und Bild eines geplanten Beitrags); nur in der geöffneten Aufgabe sichtbar
    details: text("details"),
    dueDate: date("due_date", { mode: "string" }),
    companyId: int("company_id").references(() => companies.id, { onDelete: "cascade" }),
    dealId: int("deal_id").references(() => deals.id, { onDelete: "cascade" }),
    // gesetzt bei Aufgaben, die die App selbst anlegt
    kind: mysqlEnum("kind", TASK_KINDS),
    // von Hand verschoben: automatische Termine (z. B. „Zahlung prüfen“) werden dann nicht mehr angepasst
    manualDue: boolean("manual_due").notNull().default(false),
    doneAt: timestamp("done_at"),
    ...timestamps,
  },
  (t) => [index("tasks_due_idx").on(t.dueDate), index("tasks_deal_idx").on(t.dealId)],
);

export const activities = mysqlTable(
  "activities",
  {
    id: int("id").autoincrement().primaryKey(),
    companyId: int("company_id").references(() => companies.id, { onDelete: "cascade" }),
    dealId: int("deal_id").references(() => deals.id, { onDelete: "cascade" }),
    type: mysqlEnum("type", ACTIVITY_TYPES).notNull(),
    body: text("body").notNull(),
    // Zeitpunkt des Gesprächs bzw. der Notiz; beim Anlegen und Bearbeiten änderbar („Wann“)
    createdAt: timestamp("created_at").notNull().defaultNow(),
    // zuletzt nachträglich bearbeitet (Hinweis „bearbeitet“)
    editedAt: timestamp("edited_at"),
  },
  (t) => [index("activities_company_idx").on(t.companyId, t.createdAt)],
);

// Mit wem? Personen an Notizen/Anrufen und Aufgaben (freiwillig, mehrere möglich, nie geraten)
export const activityPeople = mysqlTable(
  "activity_people",
  {
    activityId: int("activity_id")
      .notNull()
      .references(() => activities.id, { onDelete: "cascade" }),
    personId: int("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.activityId, t.personId] }), index("activity_people_person_idx").on(t.personId)],
);

export const taskPeople = mysqlTable(
  "task_people",
  {
    taskId: int("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    personId: int("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.personId] }), index("task_people_person_idx").on(t.personId)],
);

export const MAIL_STATUS = ["neu", "zugeordnet", "ignoriert"] as const;

// Per iPhone-Kurzbefehl geteilte WhatsApp-Nachrichten (POST /api/teilen). Der Text bleibt hier gespeichert,
// auch wenn die Nachricht in WhatsApp gelöscht wird. Zugeordnet wird sie als Zeitleisten-Eintrag „whatsapp“.
export const whatsappMessages = mysqlTable(
  "whatsapp_messages",
  {
    id: int("id").autoincrement().primaryKey(),
    body: text("body").notNull(),
    // Absender und Zeitpunkt: aus dem WhatsApp-Kopf „[03.12.26, 17:04:12] Name:“ gelesen (nur beim Kopieren
    // mehrerer Nachrichten / Chat-Export), sonst aus dem Kurzbefehl („von“) bzw. leer
    sender: varchar("sender", { length: 255 }),
    sentAt: timestamp("sent_at"),
    receivedAt: timestamp("received_at").notNull().defaultNow(),
    status: mysqlEnum("status", MAIL_STATUS).notNull().default("neu"),
    companyId: int("company_id").references(() => companies.id, { onDelete: "set null" }),
    activityId: int("activity_id").references(() => activities.id, { onDelete: "set null" }),
  },
  (t) => [index("whatsapp_status_idx").on(t.status, t.receivedAt)],
);
export type WhatsappMessage = typeof whatsappMessages.$inferSelect;

export const emails = mysqlTable(
  "emails",
  {
    id: int("id").autoincrement().primaryKey(),
    // ID der Nachricht in Microsoft Graph, je Postfach eindeutig
    // binär sortiert (Migration 0021): Outlook-IDs unterscheiden Groß- und Kleinschreibung
    graphId: varchar("graph_id", { length: 255 }).notNull(),
    mailbox: varchar("mailbox", { length: 120 }).notNull(),
    internetMessageId: varchar("internet_message_id", { length: 255 }),
    conversationId: varchar("conversation_id", { length: 255 }),
    outgoing: boolean("outgoing").notNull().default(false),
    fromAddress: varchar("from_address", { length: 255 }),
    fromName: varchar("from_name", { length: 255 }),
    // Empfänger kommagetrennt
    toAddresses: text("to_addresses"),
    subject: varchar("subject", { length: 500 }),
    preview: text("preview"),
    webLink: text("web_link"),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    receivedAt: timestamp("received_at").notNull(),
    companyId: int("company_id").references(() => companies.id, { onDelete: "set null" }),
    contactId: int("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    dealId: int("deal_id").references(() => deals.id, { onDelete: "set null" }),
    status: mysqlEnum("status", MAIL_STATUS).notNull().default("neu"),
    // automatische Antwort auf Mails an alte Adressen
    autoReply: mysqlEnum("auto_reply", ["gesendet", "uebersprungen", "fehler"]),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("emails_graph_idx").on(t.mailbox, t.graphId),
    index("emails_message_idx").on(t.mailbox, t.internetMessageId),
    index("emails_company_idx").on(t.companyId, t.receivedAt),
    index("emails_status_idx").on(t.status, t.receivedAt),
    index("emails_from_idx").on(t.fromAddress),
  ],
);

// Absender (ganze Adresse oder Domain), deren Mails automatisch ignoriert werden
export const mailIgnore = mysqlTable("mail_ignore", {
  id: int("id").autoincrement().primaryKey(),
  pattern: varchar("pattern", { length: 255 }).notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Stand des Abrufs je Postfach
export const mailSync = mysqlTable("mail_sync", {
  mailbox: varchar("mailbox", { length: 120 }).primaryKey(),
  lastReceivedAt: timestamp("last_received_at"),
  // Abruf nach „zuletzt verändert“, damit auch nachträglich ins Postfach verschobene Mails ankommen
  lastModifiedAt: timestamp("last_modified_at"),
  lastRunAt: timestamp("last_run_at"),
  lastError: text("last_error"),
});

// Termine aus dem Outlook-Kalender von office@ (nur gelesen; Outlook führt). Gespeichert wird ein Fenster
// von ein paar Tagen zurück bis eine Woche voraus; Firma und Person aus den Teilnehmern oder von Hand.
export const calendarEvents = mysqlTable(
  "calendar_events",
  {
    id: int("id").autoincrement().primaryKey(),
    mailbox: varchar("mailbox", { length: 120 }).notNull(),
    // binär sortiert (Migration 0028): Outlook-IDs unterscheiden Groß- und Kleinschreibung
    graphId: varchar("graph_id", { length: 255 }).notNull(),
    subject: varchar("subject", { length: 500 }).notNull(),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    allDay: boolean("all_day").notNull().default(false),
    location: varchar("location", { length: 500 }),
    joinUrl: text("join_url"),
    webLink: text("web_link"),
    // externe Teilnehmer als JSON: [{ email, name }]
    attendees: text("attendees"),
    // vom CRM selbst eingetragener Produktionstermin
    dealId: int("deal_id").references(() => deals.id, { onDelete: "set null" }),
    // zuletzt gelesener Outlook-Status (tentative = „Mit Vorbehalt“, busy = „Gebucht“): Wechsel auf gebucht bestätigt den Vorgang
    showAs: varchar("show_as", { length: 20 }),
    companyId: int("company_id").references(() => companies.id, { onDelete: "set null" }),
    personId: int("person_id").references(() => people.id, { onDelete: "set null" }),
    // Firma von Hand zugeordnet: der Abgleich überschreibt sie nicht
    manual: boolean("manual").notNull().default(false),
    // Eintrag „Termin“ in der Zeitleiste (einmal angelegt, auch wenn er später gelöscht wird)
    activityId: int("activity_id").references(() => activities.id, { onDelete: "set null" }),
    logged: boolean("logged").notNull().default(false),
    // „Wie war der Call?“ beantwortet oder weggeklickt
    reviewedAt: timestamp("reviewed_at"),
    seenAt: timestamp("seen_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("calendar_events_graph_idx").on(t.mailbox, t.graphId),
    index("calendar_events_start_idx").on(t.startAt),
    index("calendar_events_company_idx").on(t.companyId, t.startAt),
    index("calendar_events_person_idx").on(t.personId, t.startAt),
  ],
);

// Zwischenspeicher der Angebote und Rechnungen aus Lexware (nur gelesen)
export const lexwareVouchers = mysqlTable(
  "lexware_vouchers",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    number: varchar("number", { length: 64 }).notNull(),
    type: varchar("type", { length: 32 }).notNull(),
    status: varchar("status", { length: 32 }).notNull(),
    contactId: varchar("contact_id", { length: 64 }),
    contactName: varchar("contact_name", { length: 255 }),
    totalAmount: decimal("total_amount", { precision: 12, scale: 2 }),
    netAmount: decimal("net_amount", { precision: 12, scale: 2 }),
    openAmount: decimal("open_amount", { precision: 12, scale: 2 }),
    voucherDate: timestamp("voucher_date"),
    dueDate: timestamp("due_date"),
    // Tag des Zahlungseingangs laut Lexware (nicht der Tag, an dem die Zahlung zugeordnet wurde)
    paidDate: timestamp("paid_date"),
    // ID des Angebots, aus dem eine Rechnung entstanden ist
    quotationId: varchar("quotation_id", { length: 64 }),
    // Positionen als JSON: [{ name, description, quantity, unitName, net, total }]
    lineItems: text("line_items"),
    detailsLoaded: boolean("details_loaded").notNull().default(false),
    // Änderungszeitpunkt in Lexware; ändert er sich, werden Positionen und PDF neu geholt
    lexwareUpdatedAt: varchar("lexware_updated_at", { length: 40 }),
    // gehört zu keinem Vorgang (Altlast oder ausdrücklich so entschieden): nie vorschlagen, nie verknüpfen; zählt im Umsatz weiter
    archived: boolean("archived").notNull().default(false),
    // neu seit der Umstellung am 27.10.2026: wird automatisch verknüpft, als Vorgang angelegt oder zur Entscheidung vorgelegt
    fresh: boolean("fresh").notNull().default(true),
    // wartet auf deine Entscheidung „Gehört Beleg X zu Vorgang Y?“
    pending: boolean("pending").notNull().default(false),
    updatedAt: timestamp("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [index("lexware_vouchers_contact_idx").on(t.contactId, t.type), index("lexware_vouchers_number_idx").on(t.number)],
);

// PDF-Kopien verknüpfter Angebote und Rechnungen; liegen in der Datenbank und damit in der Sicherung
export const voucherFiles = mysqlTable("voucher_files", {
  voucherId: varchar("voucher_id", { length: 64 }).primaryKey(),
  pdf: customBlob("pdf").notNull(),
  size: int("size").notNull(),
  fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
});

// Einfache Schlüssel-Wert-Ablage, z. B. wann die Montags-Mail zuletzt verschickt wurde
export const appState = mysqlTable("app_state", {
  key: varchar("key", { length: 64 }).primaryKey(),
  value: text("value"),
  updatedAt: timestamp("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export type LexwareVoucher = typeof lexwareVouchers.$inferSelect;
export type Email = typeof emails.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type PersonRow = typeof people.$inferSelect;
export type Deal = typeof deals.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type DealSupplier = typeof dealSuppliers.$inferSelect;
export type ProductionDay = typeof productionDays.$inferSelect;
export type Activity = typeof activities.$inferSelect;
export type CalendarEvent = typeof calendarEvents.$inferSelect;
