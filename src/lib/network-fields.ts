// Freelancer-Netzwerk: welche Leistungen und Preise abgefragt werden. Welche Leistungen es gibt, steht nur an einer Stelle:
// Einstellungen → Kategorien für Lieferanten. Formular, Filter und Eingabe von Hand benutzen dieselben Namen; hier stehen
// nur die passenden Felder dazu. Das Formular auf screen-box.de holt sich beides über GET /api/netzwerk/<token>.

// „tag“-Preise werden im Vergleich zusätzlich auf die Stunde umgerechnet
export type PriceUnit = "tag" | "halbtag" | "stunde" | "stueck";
export type PriceField = { key: string; label: string; short: string; unit: PriceUnit; hint?: string };
// software: freies Textfeld, je Leistung anders beschriftet (gespeichert immer unter „software“)
// ware: Verleih, Räume, Material; ohne Frage nach Können und Berufsjahren, im Formular in einer eigenen Gruppe
type Fields = { software?: { label: string; placeholder: string }; ware?: true; prices: PriceField[] };
export type ServiceField = { key: string; label: string } & Fields;

const day = (key: string, label: string, short: string): PriceField => ({ key, label, short, unit: "tag" });
const piece = (key: string, label: string, short: string, hint?: string): PriceField => ({ key, label, short, unit: "stueck", hint });
const half: PriceField = { key: "halbtag", label: "Halber Tag", short: "½ Tag", unit: "halbtag" };
const hour: PriceField = { key: "stunde", label: "Stundensatz", short: "Stunde", unit: "stunde" };
const gear = [day("tag_mit", "Tagessatz mit eigenem Equipment", "Tag mit Equipment"), day("tag_ohne", "Tagessatz ohne Equipment", "Tag ohne Equipment")];
const rent = [piece("miete_tag", "Miete pro Tag", "Miete / Tag", "Für ein typisches Set; einzelne Geräte gern als eigene Zeile"), piece("miete_woche", "Miete pro Woche", "Miete / Woche")];
const offer = (placeholder: string) => ({ label: "Was bietest du an?", placeholder });

const cameras = { label: "Mit welchen Kameras hast du Erfahrung?", placeholder: "z. B. Canon, Blackmagic, Sony" };

const FIELDS: Record<string, Fields> = {
  Videograf: { software: cameras, prices: [...gear, half, { key: "ueberstunde", label: "Überstunde", short: "Überstunde", unit: "stunde" }] },
  Cutter: {
    software: { label: "Software", placeholder: "z. B. DaVinci Resolve, Fusion" },
    prices: [
      day("tag_remote", "Tagessatz remote", "Tag remote"),
      day("tag_vorort", "Tagessatz vor Ort", "Tag vor Ort"),
      hour,
      piece("reel", "Reel bis 60 Sekunden", "Reel", "9:16, Material wird geliefert, mit Untertiteln und einer Korrekturschleife"),
    ],
  },
  Fotograf: { software: cameras, prices: [day("tag", "Tagessatz", "Tag"), half, hour, piece("retusche", "Retusche pro Bild", "Retusche / Bild")] },
  Drohnenoperator: { software: { label: "Hersteller und Modell", placeholder: "z. B. DJI Mavic Pro" }, prices: [day("tag", "Tagessatz mit Drohne", "Tag"), half, piece("einsatz", "Kurzeinsatz bis 2 Stunden", "Kurzeinsatz")] },
  Ton: { prices: [...gear, half] },
  Licht: { prices: [...gear, half] },
  Sprecher: { prices: [piece("bis2min", "Aufnahme bis 2 Minuten, Nutzung im Web", "bis 2 Min."), piece("minute", "Jede weitere Minute", "weitere Min."), hour] },
  Visagist: { prices: [day("tag", "Tagessatz", "Tag"), half, piece("person", "Pro Person", "pro Person")] },
  Grafik: { software: { label: "Software", placeholder: "z. B. Illustrator, Fusion" }, prices: [day("tag", "Tagessatz", "Tag"), hour] },
  Übersetzer: { prices: [piece("wort", "Pro Wort", "pro Wort"), hour, day("tag", "Tagessatz Dolmetschen", "Tag Dolmetschen")] },
  Technikverleih: { ware: true, software: offer("z. B. Kameras, Licht, Stative"), prices: rent },
  "Kamera & Zubehör": { ware: true, software: offer("z. B. Objektive, Gimbal, Monitore"), prices: rent },
  Hardware: { ware: true, software: offer("z. B. Rechner, Speicher"), prices: [piece("stueck", "Preis pro Stück", "Stück")] },
  "Software & Abos": { ware: true, software: offer("z. B. Plug-ins, Musiklizenzen"), prices: [piece("monat", "Preis pro Monat", "Monat"), piece("jahr", "Preis pro Jahr", "Jahr")] },
  Druck: { ware: true, software: offer("z. B. Fotobücher, Roll-ups"), prices: [piece("stueck", "Preis pro Stück", "Stück")] },
  "Location & Studio": { ware: true, software: offer("z. B. Studio mit Hohlkehle, 80 m²"), prices: [piece("miete_halb", "Miete halber Tag", "½ Tag"), piece("miete_tag", "Miete ganzer Tag", "Tag")] },
  Transport: { ware: true, software: offer("z. B. Transporter mit Fahrer"), prices: [piece("pro_tag", "Preis pro Tag", "Tag"), piece("km", "Preis pro Kilometer", "km")] },
  Catering: { ware: true, software: offer("z. B. Frühstück und Mittagessen am Set"), prices: [piece("person", "Preis pro Person", "pro Person")] },
  Sonstiges: { software: { label: "Skills", placeholder: "Was kannst du besonders gut?" }, prices: [day("tag", "Tagessatz", "Tag"), half, hour] },
};
// Jede Kategorie hat Felder; neu angelegte bekommen die üblichen Sätze
export const serviceByKey = (key: string): ServiceField => ({ key, label: key, ...(Object.hasOwn(FIELDS, key) ? FIELDS[key] : { prices: [day("tag", "Tagessatz", "Tag"), half, hour] }) });
// Kategorien eines Lieferanten stehen kommagetrennt in einem Feld
export const splitTags = (tags: string | null) => (tags ?? "").split(",").map((x) => x.trim()).filter(Boolean);

// Zeile „Du selbst“ im Netzwerk: was Jens selbst anbietet, dazu alles, wofür eigene Sätze eingetragen sind
const OWN_SERVICES = ["Videograf", "Cutter", "Fotograf", "Drohnenoperator"];
export const isOwnService = (key: string, self?: ProfileData) => OWN_SERVICES.includes(key) || !!self?.leistungen.some((s) => s.key === key);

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

export const serviceName = (s: ServiceData) => (s.key === "Sonstiges" && s.bezeichnung) || s.key;

// Alle Preise eines Profils als flache Liste, feste Felder zuerst
export type Rate = { label: string; price: number; unit: string };
export function ratesOf(data: ProfileData): Rate[] {
  return data.leistungen.flatMap((s) => [
    ...serviceByKey(s.key).prices.filter((p) => s.preise[p.key] !== undefined).map((p) => ({ label: `${serviceName(s)}: ${p.label}`, price: s.preise[p.key], unit: p.unit })),
    ...s.eigene.map((e) => ({ label: `${serviceName(s)}: ${[e.text, e.einheit].filter(Boolean).join(", ")}`, price: e.preis, unit: "" })),
  ]);
}

// Weder Steuernummer noch USt-IdNr. angegeben: Hinweis beim Lieferanten und im Projekt
export const taxMissing = (d: ProfileData) => !d.steuernummer && !d.ustId;
