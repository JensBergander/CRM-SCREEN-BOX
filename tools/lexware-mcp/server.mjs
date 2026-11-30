#!/usr/bin/env node
// Lexware-MCP für SCREEN-BOX: schlanker MCP-Server (stdio, ohne Abhängigkeiten).
// Kann nur: Kontakt suchen, Kontakt anlegen, Angebot als ENTWURF anlegen.
// Es gibt bewusst kein Abschließen und kein Versenden. Das passiert in Lexware.
// Schlüssel: Umgebungsvariable LEXWARE_API_KEY (steht nur in der Claude-Konfiguration, nie im Code).

import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const API = "https://api.lexware.io/v1";
const KEY = process.env.LEXWARE_API_KEY;

const log = (...a) => console.error("[lexware-mcp]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lexware(path, init = {}) {
  if (!KEY) throw new Error("LEXWARE_API_KEY ist nicht gesetzt (siehe README.md).");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${KEY}`,
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    // Lexware erlaubt 2 Anfragen pro Sekunde
    if (res.status === 429 && attempt < 4) { await sleep(700 * (attempt + 1)); continue; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const details = Array.isArray(data?.details) ? data.details.map((d) => `${d.field}: ${d.message}`).join(", ") : "";
      throw new Error(`Lexware ${res.status}: ${data?.message ?? res.statusText} ${details}`.trim());
    }
    return data;
  }
}

// Lexware erwartet Datumsangaben mit Zeitzone (Sommer- und Winterzeit beachten)
function berlinDate(iso) {
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", timeZoneName: "shortOffset" })
    .formatToParts(new Date(`${iso}T12:00:00Z`))
    .find((p) => p.type === "timeZoneName")?.value;
  const hours = Number(offset?.replace("GMT", "") || 1);
  return `${iso}T00:00:00.000+${String(hours).padStart(2, "0")}:00`;
}
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const tools = [
  {
    name: "lexware_find_contact",
    description: "Sucht Kontakte in Lexware nach Name (Teilstring). Gibt id, Name, Kundennummer und Adresse zurück.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Name oder Teil des Namens" } }, required: ["name"] },
  },
  {
    name: "lexware_create_contact",
    description: "Legt einen neuen Kunden in Lexware an. Vorher mit lexware_find_contact prüfen, ob es ihn schon gibt. Entweder person (Einzelperson/Selbstständiger) oder companyName.",
    inputSchema: {
      type: "object",
      properties: {
        firstName: { type: "string" },
        lastName: { type: "string", description: "Nachname (bei Person Pflicht)" },
        companyName: { type: "string", description: "Firmenname; wenn gesetzt, wird eine Firma statt einer Person angelegt" },
        street: { type: "string" },
        zip: { type: "string" },
        city: { type: "string" },
        email: { type: "string" },
        phone: { type: "string" },
        note: { type: "string" },
      },
    },
  },
  {
    name: "lexware_create_quotation_draft",
    description: "Legt in Lexware ein Angebot als ENTWURF an (netto, 19 % MwSt., Standard 30 Tage gültig). Wird nie abgeschlossen oder versendet. Freitexte (introduction, remark, description) unterstützen Markdown: **fett**, __kursiv__ (doppelter Unterstrich), Aufzählung mit '- ' am Zeilenanfang, Zeilenumbruch mit \\n. title: höchstens 25 Zeichen, ohne Formatierung. Positionen: type 'text' = reiner Freitext-Posten (name, description), type 'custom' = Preisposition. Varianten: Hauptposition plus alternatives (zählen nicht in die Summe). Gibt den Link zum Entwurf zurück.",
    inputSchema: {
      type: "object",
      properties: {
        contactId: { type: "string", description: "Lexware-Kontakt-ID aus lexware_find_contact oder lexware_create_contact" },
        title: { type: "string", description: "Überschrift, höchstens 25 Zeichen, Standard: Angebot" },
        introduction: { type: "string", description: "Einleitungstext (max. 2000 Zeichen, Markdown). Anrede als erste Zeile mitgeben." },
        remark: { type: "string", description: "Schlusstext (max. 2000 Zeichen, Markdown)" },
        validDays: { type: "number", description: "Gültigkeit in Tagen, Standard 30" },
        dryRun: { type: "boolean", description: "Wenn true: nichts senden, nur den Aufbau (JSON) zurückgeben" },
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["custom", "text"], description: "custom = Preisposition (Standard), text = Freitext-Posten ohne Preis" },
              name: { type: "string", description: "Bezeichnung (max. 255 Zeichen, keine Formatierung)" },
              description: { type: "string", description: "Beschreibung (max. 2000 Zeichen, Markdown)" },
              quantity: { type: "number", description: "Menge, Standard 1" },
              unitName: { type: "string", description: "z. B. pauschal, Stunde, km; Standard pauschal" },
              netPrice: { type: "number", description: "Einzelpreis netto in Euro (nur bei custom)" },
              discountPercentage: { type: "number" },
              optional: { type: "boolean", description: "Optionale Position, zählt nicht in die Summe" },
              alternatives: {
                type: "array",
                description: "Alternativpositionen zu dieser Hauptposition (z. B. Variante B). Zählen nicht in die Summe.",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    description: { type: "string" },
                    quantity: { type: "number" },
                    unitName: { type: "string" },
                    netPrice: { type: "number" },
                  },
                  required: ["name", "netPrice"],
                },
              },
            },
            required: ["name"],
          },
        },
      },
      required: ["contactId", "items"],
    },
  },
  {
    name: "lexware_get_quotation",
    description: "Liest ein Angebot aus Lexware (auch Entwürfe) und gibt Titel, Status, Positionen und Summen zurück. Zur Kontrolle nach dem Anlegen.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Angebots-ID" } }, required: ["id"] },
  },
  {
    name: "angebotslink_erzeugen",
    description: "Erzeugt persönliche Links für das Angebots-Anschreiben (Terminbuchung und Vorlagen auf screen-box.de). Wer über so einen Link mit genau dieser E-Mail-Adresse bucht oder eine Vorlage anfordert, überspringt die E-Mail-Bestätigung. Der Link enthält nur einen Prüfwert, nicht die Adresse. Für jeden Angebotsempfänger einmal aufrufen und die Links in den Freitext der Lexware-Mail setzen (mit https://).",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "E-Mail-Adresse des Angebotsempfängers (genau die, an die das Angebot geht)" },
        name: { type: "string", description: "Unternehmen oder Name für die Link-Adresse, z. B. Chaou (wird zu screen-box.de/termin/chaou-…)" },
        tage: { type: "number", description: "Gültigkeit in Tagen, Standard 60" },
        angebot: { type: "string", description: "Angebotsnummer oder kurzer Titel, erscheint im Website-Admin unter Angebotslinks (freiwillig)" },
        vorlagen: { type: "array", items: { type: "string" }, description: "Vorlagen-Kennungen, z. B. model-release, einwilligung-mitarbeiterfotos, fotos-veranstaltung, drehgenehmigung, checkliste-mitarbeiter-shooting, briefing-videoproduktion, briefing-pressetermin, briefing-eventfotografie. Ohne Angabe nur der Termin-Link." },
      },
      required: ["email", "name"],
    },
  },
];


// --- Persönliche Links fürs Anschreiben ---
// Das Geheimnis liegt nur auf dem Mac in der .env.local der Website (ANGEBOTSLINK_SECRET) und auf dem Server der Website.
const SITE = "https://screen-box.de";
function linkSecret() {
  if (process.env.ANGEBOTSLINK_SECRET) return process.env.ANGEBOTSLINK_SECRET;
  const datei = process.env.ANGEBOTSLINK_ENV_DATEI || `${homedir()}/Projekte/WEBSITE/SCREEN-BOX/.env.local`;
  let text = "";
  try { text = readFileSync(datei, "utf8"); } catch { throw new Error(`Datei nicht lesbar: ${datei}. ANGEBOTSLINK_SECRET fehlt.`); }
  const m = text.match(/^\s*ANGEBOTSLINK_SECRET\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m);
  if (!m) throw new Error(`ANGEBOTSLINK_SECRET steht nicht in ${datei}. Siehe 00-kontext/aufgabe-angebotslink.md.`);
  return m[1].trim();
}
// Format: /termin/<name>-<code>, code = <Ablauf als Tage seit 01.01.2026, Basis 36, 2 Zeichen><10 Zeichen Prüfwert, hex>
const LINK_EPOCHE = "2026-01-01";
const tageSeit = (iso) => Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${LINK_EPOCHE}T12:00:00Z`)) / 86400000);
export function linkSlug(name) {
  return String(name || "").toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/g, "");
}
export function linkPruefwert(secret, email, slug, bis) {
  return createHmac("sha256", secret).update(`angebotslink:${email.trim().toLowerCase()}:${slug}:${bis}`).digest("hex").slice(0, 10);
}
// Jeder Link wird bei der Website angemeldet, damit der Admin (screen-box.de/admin/angebotslinks)
// auch „noch nicht geöffnet“ zeigt. Die Website nimmt nur Links an, deren Prüfwert passt.
async function linkAnmelden(daten) {
  const ziel = process.env.ANGEBOTSLINK_ANMELDEN_URL || `${SITE}/api/angebotslink/anmelden`;
  try {
    const res = await fetch(ziel, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(daten), signal: AbortSignal.timeout(10000) });
    if (res.ok) return { angemeldet: true };
    const j = await res.json().catch(() => ({}));
    return { angemeldet: false, hinweis: `Website hat die Anmeldung abgelehnt (${res.status}): ${j.error ?? "unbekannt"}. Der Link funktioniert trotzdem, erscheint aber nicht im Admin unter Angebotslinks.` };
  } catch (e) {
    return { angemeldet: false, hinweis: `Website nicht erreichbar (${e.message}). Der Link funktioniert, erscheint aber nicht im Admin unter Angebotslinks.` };
  }
}
async function angebotslink(a) {
  const email = String(a.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Ungültige E-Mail-Adresse");
  const slug = linkSlug(a.name);
  if (!slug) throw new Error("Name oder Unternehmen fehlt (für die Link-Adresse)");
  const tage = Math.min(Math.max(Number(a.tage) || 60, 1), 180);
  const bisIso = addDays(todayIso(), tage);
  const bis = tageSeit(bisIso).toString(36).padStart(2, "0");
  const code = `${slug}-${bis}${linkPruefwert(linkSecret(), email, slug, bis)}`;
  const out = { gueltigBis: bisIso, termin: `${SITE}/termin/${code}` };
  const vorlagen = Array.isArray(a.vorlagen) ? a.vorlagen.map((v) => String(v).replace(/[^a-z0-9-]/g, "")).filter(Boolean) : [];
  if (vorlagen.length) out.vorlagen = Object.fromEntries(vorlagen.map((k) => [k, `${SITE}/vorlagen/${k}/${code}`]));
  const segmentCode = code.slice(slug.length + 1);
  Object.assign(out, await linkAnmelden({ email, name: String(a.name).trim(), slug, code: segmentCode, gueltigBis: bisIso, vorlagen, angebot: a.angebot ? String(a.angebot) : null }));
  return out;
}

function priced(i) {
  return {
    type: "custom",
    name: i.name,
    description: i.description || undefined,
    quantity: i.quantity ?? 1,
    unitName: i.unitName || "pauschal",
    unitPrice: { currency: "EUR", netAmount: i.netPrice, taxRatePercentage: 19 },
  };
}

function buildQuotationBody(a) {
  if (!a.items?.length) throw new Error("Mindestens eine Position angeben.");
  if (a.title && a.title.length > 25) throw new Error(`title darf höchstens 25 Zeichen haben (aktuell ${a.title.length}).`);
  if (a.introduction && a.introduction.length > 2000) throw new Error("introduction ist länger als 2000 Zeichen.");
  if (a.remark && a.remark.length > 2000) throw new Error("remark ist länger als 2000 Zeichen.");
  const today = todayIso();
  const lineItems = a.items.map((i) => {
    if (i.description && i.description.length > 2000) throw new Error(`Beschreibung von "${i.name}" ist länger als 2000 Zeichen.`);
    if (i.type === "text") return { type: "text", name: i.name, description: i.description || undefined };
    if (typeof i.netPrice !== "number") throw new Error(`Position "${i.name}": netPrice fehlt.`);
    const item = priced(i);
    if (i.discountPercentage) item.discountPercentage = i.discountPercentage;
    if (i.optional) item.optional = true;
    if (i.alternatives?.length) item.subItems = i.alternatives.map((alt) => ({ ...priced(alt), alternative: true }));
    return item;
  });
  return {
    voucherDate: berlinDate(today),
    expirationDate: berlinDate(addDays(today, a.validDays ?? 30)),
    address: { contactId: a.contactId },
    lineItems,
    totalPrice: { currency: "EUR" },
    taxConditions: { taxType: "net" },
    title: a.title || "Angebot",
    introduction: a.introduction || undefined,
    remark: a.remark || undefined,
  };
}

async function callTool(name, a) {
  if (name === "lexware_find_contact") {
    const data = await lexware(`/contacts?name=${encodeURIComponent(a.name)}&size=20`);
    return (data.content ?? []).map((c) => ({
      id: c.id,
      name: c.company?.name ?? [c.person?.firstName, c.person?.lastName].filter(Boolean).join(" "),
      customerNumber: c.roles?.customer?.number ?? null,
      archived: c.archived,
      address: c.addresses?.billing?.[0] ?? null,
    }));
  }
  if (name === "lexware_create_contact") {
    const body = { version: 0, roles: { customer: {} } };
    if (a.companyName) {
      body.company = { name: a.companyName };
    } else {
      if (!a.lastName) throw new Error("lastName fehlt.");
      body.person = { firstName: a.firstName, lastName: a.lastName };
    }
    if (a.street || a.zip || a.city) body.addresses = { billing: [{ street: a.street, zip: a.zip, city: a.city, countryCode: "DE" }] };
    if (a.email) body.emailAddresses = { business: [a.email] };
    if (a.phone) body.phoneNumbers = { business: [a.phone] };
    if (a.note) body.note = a.note;
    const created = await lexware("/contacts", { method: "POST", body: JSON.stringify(body) });
    return { id: created.id, url: `https://app.lexware.de/permalink/contacts/view/${created.id}` };
  }
  if (name === "lexware_create_quotation_draft") {
    const body = buildQuotationBody(a);
    if (a.dryRun) return { dryRun: true, body };
    // Ohne ?finalize=true bleibt das Angebot ein Entwurf
    const data = await lexware("/quotations", { method: "POST", body: JSON.stringify(body) });
    return { id: data.id, status: "Entwurf", url: `https://app.lexware.de/permalink/quotations/edit/${data.id}` };
  }
  if (name === "angebotslink_erzeugen") return await angebotslink(a);
  if (name === "lexware_get_quotation") {
    const q = await lexware(`/quotations/${encodeURIComponent(a.id)}`);
    return {
      id: q.id, voucherNumber: q.voucherNumber, status: q.voucherStatus, title: q.title,
      totalPrice: q.totalPrice, taxAmounts: q.taxAmounts, introduction: q.introduction, remark: q.remark,
      lineItems: q.lineItems,
      url: `https://app.lexware.de/permalink/quotations/edit/${q.id}`,
    };
  }
  throw new Error(`Unbekanntes Werkzeug: ${name}`);
}


if (process.argv[2] === "--print-body") {
  let raw = "";
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => { console.log(JSON.stringify(buildQuotationBody(JSON.parse(raw)), null, 2)); process.exit(0); });
} else {
// --- MCP über stdio: eine JSON-RPC-Nachricht pro Zeile ---
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // Benachrichtigungen (z. B. initialized) brauchen keine Antwort
  try {
    if (method === "initialize") {
      return send({ jsonrpc: "2.0", id, result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "lexware-screenbox", version: "1.0.0" },
      } });
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
    if (method === "tools/call") {
      try {
        const out = await callTool(params.name, params.arguments ?? {});
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] } });
      } catch (e) {
        return send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: String(e.message ?? e) }] } });
      }
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Methode nicht unterstützt: ${method}` } });
  } catch (e) {
    log(e);
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e.message ?? e) } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch (e) { log("Ungültige Nachricht", e.message); }
  }
});
log("bereit", KEY ? "(Schlüssel gesetzt)" : "(ACHTUNG: LEXWARE_API_KEY fehlt)");
}
