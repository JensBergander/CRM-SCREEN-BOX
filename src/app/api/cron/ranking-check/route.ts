import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { rankingAbruf } from "@/lib/ranking";

// Prüft nur, ob der Ranking-Bericht der Website für die Montags-Mail ankommt
// (02.12.2026). Schickt keine Mail, ändert nichts, liefert nur „ok“ und Zahlen.
// Schlüssel: CRON_SECRET oder RANKING_BERICHT_KEY (Letzterer seit 02.12.2026, damit
// die Prüfung ohne den Cron-Schlüssel geht; die Antwort enthält keine CRM-Daten).
// curl -s "https://crm.screen-box.de/api/cron/ranking-check?key=<RANKING_BERICHT_KEY>"
function erlaubt(key: string | null): boolean {
  if (!key) return false;
  const ok = (wert: string | undefined) => {
    if (!wert) return false;
    const a = Buffer.from(key), b = Buffer.from(wert);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  return ok(process.env.CRON_SECRET) || ok(process.env.RANKING_BERICHT_KEY);
}

export async function GET(request: NextRequest) {
  if (!erlaubt(request.nextUrl.searchParams.get("key"))) {
    return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  }
  const { bericht, grund } = await rankingAbruf();
  return NextResponse.json({
    ok: !!bericht,
    grund,
    ...(bericht ? { zeitraum: `${bericht.von} bis ${bericht.bis}`, gewinner: bericht.gewinner.length, verlierer: bericht.verlierer.length, top: bericht.top.length } : {}),
  });
}
