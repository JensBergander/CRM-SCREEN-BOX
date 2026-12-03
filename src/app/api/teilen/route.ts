import { timingSafeEqual } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { whatsappMessages } from "@/db/schema";
import { parseWhatsapp } from "@/lib/whatsapp-parse";

// Empfängt eine WhatsApp-Nachricht vom iPhone-Kurzbefehl „An CRM“ und legt sie im Posteingang ab.
// POST https://crm.screen-box.de/api/teilen
//   Header  Authorization: Bearer <SHARE_TOKEN>
//   Body    JSON {"text": "…", "von": "…"} („von“ freiwillig) oder einfach der Text
const MAX = 20_000;

function allowed(request: NextRequest) {
  const secret = process.env.SHARE_TOKEN;
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || secret.length < 16) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request: NextRequest): Promise<{ text: string; from: string | null }> {
  const raw = await request.text();
  if ((request.headers.get("content-type") ?? "").includes("json")) {
    try {
      const data = JSON.parse(raw) as { text?: unknown; von?: unknown };
      return {
        text: typeof data.text === "string" ? data.text : "",
        from: typeof data.von === "string" ? data.von : null,
      };
    } catch {
      // kein gültiges JSON: als Text nehmen
    }
  }
  return { text: raw, from: null };
}

export async function POST(request: NextRequest) {
  if (!allowed(request)) return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  const { text, from } = await readBody(request);
  const parsed = parseWhatsapp(text.slice(0, MAX));
  const body = parsed.body;
  if (!body) return NextResponse.json({ error: "Kein Text übergeben" }, { status: 400 });
  // Absender aus dem WhatsApp-Kopf ist genauer als die Eingabe im Kurzbefehl
  const sender = parsed.sender || from?.trim().slice(0, 255) || null;

  // Doppelt geteilt (zweimal getippt): dieselbe Nachricht innerhalb von 10 Minuten nur einmal speichern
  const [same] = await db
    .select({ id: whatsappMessages.id })
    .from(whatsappMessages)
    .where(and(eq(whatsappMessages.body, body), gt(whatsappMessages.receivedAt, new Date(Date.now() - 10 * 60_000))))
    .limit(1);
  if (same) return NextResponse.json({ ok: true, id: same.id, message: "War schon im CRM" });

  const [result] = await db.insert(whatsappMessages).values({ body, sender, sentAt: parsed.sentAt });
  const known = [sender && `von ${sender}`, parsed.sentAt && "mit Uhrzeit"].filter(Boolean).join(", ");
  return NextResponse.json({ ok: true, id: result.insertId, message: `Im CRM-Posteingang gespeichert${known ? ` (${known})` : ""}` });
}
