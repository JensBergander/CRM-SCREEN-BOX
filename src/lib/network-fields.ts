// Freelancer-Netzwerk: welche Leistungen und Preise abgefragt werden. Das Formular auf screen-box.de bekommt diese
// Liste vom CRM (GET /api/netzwerk/<token>) und zeigt genau diese Felder; Änderungen hier wirken dort sofort.

// „tag“-Preise werden im Vergleich zusätzlich auf die Stunde umgerechnet
export type PriceUnit = "tag" | "halbtag" | "stunde" | "stueck";
export type PriceField = { key: string; label: string; short: string; unit: PriceUnit; hint?: string };
// software: freies Textfeld neben der Berufserfahrung, je Leistung anders beschriftet (gespeichert immer unter „software“)
export type ServiceField = { key: string; label: string; software?: { label: string; placeholder: string }; prices: PriceField[] };

const day = (key: string, label: string, short: string): PriceField => ({ key, label, short, unit: "tag" });
const half: PriceField = { key: "halbtag", label: "Halber Tag", short: "½ Tag", unit: "halbtag" };
const hour: PriceField = { key: "stunde", label: "Stundensatz", short: "Stunde", unit: "stunde" };
const gear = [day("tag_mit", "Tagessatz mit eigenem Equipment", "Tag mit Equipment"), day("tag_ohne", "Tagessatz ohne Equipment", "Tag ohne Equipment")];

const cameras = { label: "Mit welchen Kameras hast du Erfahrung?", placeholder: "z. B. Canon, Blackmagic, Sony" };

// key = Kategorie der Lieferanten (Einstellungen → Kategorien); „Sonstiges“ hat keine
export const SERVICES: ServiceField[] = [
  { key: "Videograf", label: "Kamera / Video", software: cameras, prices: [...gear, half, { key: "ueberstunde", label: "Überstunde", short: "Überstunde", unit: "stunde" }] },
  {
    key: "Cutter",
    label: "Schnitt / Postproduktion",
    software: { label: "Software", placeholder: "z. B. DaVinci Resolve, Fusion" },
    prices: [
      day("tag_remote", "Tagessatz remote", "Tag remote"),
      day("tag_vorort", "Tagessatz vor Ort", "Tag vor Ort"),
      hour,
      { key: "reel", label: "Reel bis 60 Sekunden", short: "Reel", unit: "stueck", hint: "9:16, Material wird geliefert, mit Untertiteln und einer Korrekturschleife" },
    ],
  },
  {
    key: "Fotograf",
    label: "Fotografie",
    software: cameras,
    prices: [day("tag", "Tagessatz", "Tag"), half, hour, { key: "retusche", label: "Retusche pro Bild", short: "Retusche / Bild", unit: "stueck" }],
  },
  { key: "Drohnenoperator", label: "Drohne", software: { label: "Hersteller und Modell", placeholder: "z. B. DJI Mavic Pro" }, prices: [day("tag", "Tagessatz mit Drohne", "Tag"), half, { key: "einsatz", label: "Kurzeinsatz bis 2 Stunden", short: "Kurzeinsatz", unit: "stueck" }] },
  { key: "Ton", label: "Ton", prices: [...gear, half] },
  { key: "Licht", label: "Licht", prices: [...gear, half] },
  {
    key: "Sprecher",
    label: "Sprecher / Voice-over",
    prices: [
      { key: "bis2min", label: "Aufnahme bis 2 Minuten, Nutzung im Web", short: "bis 2 Min.", unit: "stueck" },
      { key: "minute", label: "Jede weitere Minute", short: "weitere Min.", unit: "stueck" },
      hour,
    ],
  },
  { key: "Visagist", label: "Make-up / Haare", prices: [day("tag", "Tagessatz", "Tag"), half, { key: "person", label: "Pro Person", short: "pro Person", unit: "stueck" }] },
  { key: "Grafik", label: "Grafik / Motion Design", software: { label: "Software", placeholder: "z. B. Illustrator, Fusion" }, prices: [day("tag", "Tagessatz", "Tag"), hour] },
  { key: "Übersetzer", label: "Übersetzung", prices: [{ key: "wort", label: "Pro Wort", short: "pro Wort", unit: "stueck" }, hour, day("tag", "Tagessatz Dolmetschen", "Tag Dolmetschen")] },
  { key: "Sonstiges", label: "Sonstiges", software: { label: "Skills", placeholder: "Was kannst du besonders gut?" }, prices: [day("tag", "Tagessatz", "Tag"), half, hour] },
];
// Zeile „Du selbst“ im Netzwerk: was Jens selbst anbietet, dazu alles, wofür eigene Sätze eingetragen sind
const OWN_SERVICES = ["Videograf", "Cutter", "Fotograf", "Drohnenoperator"];
export const isOwnService = (key: string, self?: ProfileData) => OWN_SERVICES.includes(key) || !!self?.leistungen.some((s) => s.key === key);
export const serviceByKey = (key: string) => SERVICES.find((s) => s.key === key);

export const LEVELS = { sehr_gut: "Sehr gut", gut: "Gut", grundwissen: "Grundwissen" } as const;
export const EMPLOYMENT = { haupt: "Ja, hauptberuflich", neben: "Ja, nebenberuflich", noch_nicht: "Noch nicht" } as const;
export const RADIUS = { remote: "Nur remote", "50": "bis 50 km", "150": "bis 150 km", deutschland: "Deutschlandweit", dach: "Deutschland, Österreich, Schweiz", europa: "Europaweit" } as const;
export const COUNTRIES = { DE: "Deutschland", AT: "Österreich", CH: "Schweiz", XX: "Anderes Land" } as const;

export const CONSENT_TEXT =
  "Ich bin einverstanden, dass SCREEN-BOX (Jens Bergander) meine Angaben speichert, um mich für Projekte anzufragen und Konditionen zu vergleichen. Meine Angaben werden nicht veröffentlicht. Nach 24 Monaten werde ich per E-Mail gefragt, ob ich dabei bleiben möchte. Meine Einwilligung kann ich jederzeit widerrufen.";

export type ServiceData = {
  key: string;
  bezeichnung?: string;
  niveau?: keyof typeof LEVELS;
  jahre?: number;
  software?: string;
  preise: Record<string, number>;
  eigene: { text: string; preis: number; einheit?: string }[];
};

export type ProfileData = {
  vorname?: string;
  nachname?: string;
  firma?: string;
  email?: string;
  mobil?: string;
  website?: string;
  instagram?: string;
  linkedin?: string;
  sprachen?: string;
  ueber?: string;
  leistungen: ServiceData[];
  tagStunden?: number;
  verhandelbar?: boolean;
  kmSatz?: number;
  preisNotiz?: string;
  equipment?: string;
  radius?: keyof typeof RADIUS;
  vorlauf?: string;
  auto?: boolean;
  whiteLabel?: boolean;
  haftpflicht?: boolean;
  drohne?: string;
  arbeitsweise?: string;
  preisliste?: string;
  referenzen?: { url: string; anteil?: string }[];
  selbststaendig?: keyof typeof EMPLOYMENT;
  rechnungName?: string;
  strasse?: string;
  plz?: string;
  ort?: string;
  land?: keyof typeof COUNTRIES;
  kleinunternehmer?: boolean;
  steuernummer?: string;
  ustId?: string;
  steuerSpaeter?: boolean;
};

const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 2 });
// 640 → „640 €“, 0.12 → „0,12 €“, 12.5 → „12,50 €“
export const price = (v: number) => (Number.isInteger(v) ? money.format(v) : money.format(v).replace(/,(\d)(?=\D|$)/, ",$10"));

export const serviceName = (s: ServiceData) => (s.key === "Sonstiges" && s.bezeichnung) || serviceByKey(s.key)?.label || s.key;

// Alle Preise eines Profils als flache Liste, feste Felder zuerst
export type Rate = { label: string; price: number; unit: string };
export function ratesOf(data: ProfileData): Rate[] {
  return data.leistungen.flatMap((s) => [
    ...(serviceByKey(s.key)?.prices ?? []).filter((p) => s.preise[p.key] !== undefined).map((p) => ({ label: `${serviceName(s)}: ${p.label}`, price: s.preise[p.key], unit: p.unit })),
    ...s.eigene.map((e) => ({ label: `${serviceName(s)}: ${[e.text, e.einheit].filter(Boolean).join(", ")}`, price: e.preis, unit: "" })),
  ]);
}

// Weder Steuernummer noch USt-IdNr. angegeben: Hinweis beim Lieferanten und im Projekt
export const taxMissing = (d: ProfileData) => !d.steuernummer && !d.ustId;
