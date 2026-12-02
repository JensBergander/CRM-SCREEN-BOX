import { NextResponse, type NextRequest } from "next/server";
import { rankingAbruf } from "@/lib/ranking";

// Prüft nur, ob der Ranking-Bericht der Website für die Montags-Mail ankommt
// (02.12.2026). Schickt keine Mail, ändert nichts. Gleicher Schlüssel wie der Cron:
// curl -s "https://crm.screen-box.de/api/cron/ranking-check?key=<CRON_SECRET>"
export async function GET(request: NextRequest) {
  const key = request.nextUrl.searchParams.get("key");
  if (!process.env.CRON_SECRET || key !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  }
  const { bericht, grund } = await rankingAbruf();
  return NextResponse.json({
    ok: !!bericht,
    grund,
    ...(bericht ? { zeitraum: `${bericht.von} bis ${bericht.bis}`, gewinner: bericht.gewinner.length, verlierer: bericht.verlierer.length, top: bericht.top.length } : {}),
  });
}
