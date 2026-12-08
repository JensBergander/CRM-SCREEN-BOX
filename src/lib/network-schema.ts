import "server-only";
import { z } from "zod";
import { COUNTRIES, EMPLOYMENT, LEVELS, RADIUS, serviceByKey } from "./network-fields";

// Prüfung der Angaben aus dem öffentlichen Formular. Alles kommt von Fremden: Längen begrenzt, Links nur http(s).
const keys = <T extends Record<string, string>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const opt = (max: number) => z.string().trim().max(max, "Ein Text ist zu lang.").optional().transform((v) => v || undefined);
const must = (max: number, message: string) => z.string({ error: message }).trim().min(1, message).max(max, "Ein Text ist zu lang.");

function toUrl(v: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}
const link = (what: string) =>
  z.string().trim().max(500, "Ein Link ist zu lang.").optional().transform((v, ctx) => {
    if (!v) return undefined;
    const url = toUrl(v);
    if (!url) ctx.addIssue({ code: "custom", message: `${what}: Der Link ist ungültig.` });
    return url ?? undefined;
  });

const amount = z.number({ error: "Bitte Preise als Zahl eingeben." }).positive("Preise müssen größer als 0 sein.").max(100_000, "Ein Preis ist zu hoch.").transform((v) => Math.round(v * 100) / 100);

const service = z
  .object({
    key: z.string(),
    bezeichnung: opt(80),
    niveau: z.enum(keys(LEVELS), { error: "Bitte bei jeder Leistung angeben, wie gut du sie beherrschst." }),
    jahre: z.number().int().min(0).max(60, "Bitte die Berufsjahre prüfen.").optional(),
    software: opt(200),
    preise: z.record(z.string(), amount),
    eigene: z.array(z.object({ text: must(120, "Bitte eigene Preiszeilen benennen."), preis: amount, einheit: opt(40) })).max(15, "Höchstens 15 eigene Zeilen je Leistung."),
  })
  .superRefine((s, ctx) => {
    const def = serviceByKey(s.key);
    if (!def) return ctx.addIssue({ code: "custom", message: "Unbekannte Leistung." });
    if (s.key === "Sonstiges" && !s.bezeichnung) ctx.addIssue({ code: "custom", message: "Bitte bei „Sonstiges“ eintragen, was du anbietest." });
    if (Object.keys(s.preise).some((k) => !def.prices.some((p) => p.key === k))) ctx.addIssue({ code: "custom", message: "Unbekanntes Preisfeld." });
    if (!Object.keys(s.preise).length && !s.eigene.length) ctx.addIssue({ code: "custom", message: `${def.label}: Bitte mindestens einen Preis eintragen.` });
  });

export const services = z
  .array(service)
  .min(1, "Bitte mindestens eine Leistung auswählen.")
  .max(11)
  .refine((l) => new Set(l.map((s) => s.key)).size === l.length, "Eine Leistung ist doppelt.");

const taxId = opt(30).transform((v) => v?.replace(/[\s.-]/g, "").toUpperCase());
const VAT: Record<string, RegExp> = { DE: /^DE\d{9}$/, AT: /^ATU\d{8}$/, CH: /^CHE\d{9}(MWST|TVA|IVA)?$/ };

export const profileSchema = z
  .object({
    vorname: must(120, "Bitte deinen Vornamen eintragen."),
    nachname: must(120, "Bitte deinen Nachnamen eintragen."),
    firma: opt(200),
    email: z.string({ error: "Bitte deine E-Mail-Adresse eintragen." }).trim().toLowerCase().max(255).pipe(z.email("Die E-Mail-Adresse ist ungültig.")),
    mobil: must(64, "Bitte deine Handynummer eintragen.").refine((v) => /^[+\d][\d\s/().-]{5,}$/.test(v), "Die Handynummer ist ungültig."),
    website: link("Website"),
    // „@name“ oder „name“ statt eines Links genügt
    instagram: z.string().optional().transform((v) => (v && /^\s*(@[\w.]+|\w+)\s*$/.test(v) ? `https://www.instagram.com/${v.trim().replace(/^@/, "")}` : v)).pipe(link("Instagram")),
    linkedin: link("LinkedIn"),
    sprachen: opt(200),
    ueber: opt(2000),
    leistungen: services,
    tagStunden: z.number().min(1).max(16, "Ein Arbeitstag hat höchstens 16 Stunden.").optional(),
    verhandelbar: z.boolean().optional(),
    kmSatz: amount.optional(),
    preisNotiz: opt(1000),
    equipment: opt(2000),
    radius: z.enum(keys(RADIUS), { error: "Bitte angeben, wo du arbeitest." }),
    vorlauf: opt(120),
    auto: z.boolean().optional(),
    whiteLabel: z.boolean().optional(),
    haftpflicht: z.boolean().optional(),
    drohne: opt(300),
    arbeitsweise: opt(2000),
    preisliste: link("Preisliste"),
    referenzen: z.array(z.object({ url: link("Referenz"), anteil: opt(300) })).max(5).optional().transform((l) => l?.flatMap((r) => (r.url ? [{ url: r.url, anteil: r.anteil }] : []))),
    selbststaendig: z.enum(keys(EMPLOYMENT), { error: "Bitte angeben, ob du selbstständig bist." }),
    rechnungName: must(200, "Bitte den Namen für Rechnungen eintragen."),
    strasse: must(255, "Bitte Straße und Hausnummer eintragen."),
    plz: must(16, "Bitte die Postleitzahl eintragen."),
    ort: must(120, "Bitte den Ort eintragen."),
    land: z.enum(keys(COUNTRIES), { error: "Bitte das Land auswählen." }),
    kleinunternehmer: z.boolean({ error: "Bitte angeben, ob du Kleinunternehmer bist." }),
    steuernummer: opt(40),
    ustId: taxId,
    steuerSpaeter: z.boolean().optional(),
  })
  .superRefine((d, ctx) => {
    const days = d.leistungen.some((s) => serviceByKey(s.key)?.prices.some((p) => p.unit === "tag" && s.preise[p.key] !== undefined));
    if (days && !d.tagStunden) ctx.addIssue({ code: "custom", message: "Bitte angeben, wie viele Stunden dein Tagessatz umfasst." });
    if (!d.steuernummer && !d.ustId && !d.steuerSpaeter) ctx.addIssue({ code: "custom", message: "Bitte Steuernummer oder USt-IdNr. eintragen, oder „Reiche ich vor dem ersten Auftrag nach“ ankreuzen." });
    if (d.ustId && !(VAT[d.ustId.slice(0, 2)] ?? /^[A-Z]{2}[A-Z0-9]{2,12}$/).test(d.ustId)) {
      ctx.addIssue({ code: "custom", message: "Die USt-IdNr. hat nicht das richtige Format, z. B. DE123456789 oder ATU12345678." });
    }
  });
