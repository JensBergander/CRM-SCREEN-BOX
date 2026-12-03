import { fromBerlin } from "./appointments";

// WhatsApp setzt beim Kopieren mehrerer Nachrichten und im Chat-Export vor jede Nachricht einen Kopf:
//   iPhone:  [03.12.26, 17:04:12] Max Mustermann: Text
//   Android: 03.12.26, 17:04 - Max Mustermann: Text
// Daraus Absender und Zeitpunkt lesen. Eine einzeln geteilte Nachricht hat keinen Kopf, dann bleibt alles leer.
const HEAD = /^\[?(\d{1,2})[./](\d{1,2})[./](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s*(?:-\s*)?([^:\n]{1,80}?):\s?(.*)$/;

export type ParsedWhatsapp = { body: string; sender: string | null; sentAt: Date | null };

const pad = (n: string | number) => String(n).padStart(2, "0");

function toDate(d: string, m: string, y: string, h: string, min: string, s?: string): Date | null {
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  const day = Number(d), month = Number(m), hour = Number(h), minute = Number(min);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const at = fromBerlin(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(s ?? 0)}`);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function parseWhatsapp(raw: string): ParsedWhatsapp {
  // Unsichtbare Richtungszeichen und schmale Leerzeichen aus WhatsApp entfernen
  const text = raw.replace(/[‎‏‪-‮]/g, "").replace(/[  ]/g, " ").trim();
  const lines = text.split(/\r?\n/);
  if (!HEAD.test(lines[0] ?? "")) return { body: text, sender: null, sentAt: null };

  const messages: { sender: string; at: Date | null; lines: string[] }[] = [];
  for (const line of lines) {
    const m = HEAD.exec(line);
    if (m) messages.push({ sender: m[7].trim(), at: toDate(m[1], m[2], m[3], m[4], m[5], m[6]), lines: [m[8]] });
    else messages.at(-1)!.lines.push(line);
  }
  const senders = [...new Set(messages.map((m) => m.sender))];
  const sentAt = messages[0].at;
  // Nur einer schreibt: Köpfe weglassen. Gespräch: „Name: Text“ behalten, damit klar bleibt, wer was sagt.
  const body = senders.length === 1
    ? messages.map((m) => m.lines.join("\n")).join("\n")
    : messages.map((m) => `${m.sender}: ${m.lines.join("\n")}`).join("\n");
  return { body: body.trim(), sender: senders.join(", ").slice(0, 255), sentAt };
}
