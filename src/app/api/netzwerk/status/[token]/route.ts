import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { answerStatus, openStatus, STATUS_ACTIONS } from "@/lib/network";
import { fromWebsite } from "@/lib/network-auth";

// screen-box.de/netzwerk/status/<token>: im Netzwerk bleiben, archivieren oder Löschung beantragen
export async function GET(request: NextRequest, { params }: RouteContext<"/api/netzwerk/status/[token]">) {
  if (!fromWebsite(request)) return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  return NextResponse.json(await openStatus((await params).token));
}

export async function POST(request: NextRequest, { params }: RouteContext<"/api/netzwerk/status/[token]">) {
  if (!fromWebsite(request)) return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  const action = z.enum(STATUS_ACTIONS).safeParse(((await request.json().catch(() => null)) as { aktion?: unknown } | null)?.aktion);
  if (!action.success) return NextResponse.json({ error: "Unbekannte Auswahl" }, { status: 400 });
  return NextResponse.json({ status: (await answerStatus((await params).token, action.data)) ? "ok" : "ungueltig" });
}
