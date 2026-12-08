import { NextResponse, type NextRequest } from "next/server";
import { openForm, submitForm } from "@/lib/network";
import { fromWebsite } from "@/lib/network-auth";
import { COUNTRIES, EMPLOYMENT, LEVELS, RADIUS, SERVICES } from "@/lib/network-fields";
import { profileSchema } from "@/lib/network-schema";

// Profilformular auf screen-box.de/netzwerk/<token>: Felder und Vorbelegung holen, Angaben speichern
export async function GET(request: NextRequest, { params }: RouteContext<"/api/netzwerk/[token]">) {
  if (!fromWebsite(request)) return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  const form = await openForm((await params).token);
  return NextResponse.json(form.status === "ok" ? { ...form, felder: { services: SERVICES, levels: LEVELS, employment: EMPLOYMENT, radius: RADIUS, countries: COUNTRIES } } : form);
}

export async function POST(request: NextRequest, { params }: RouteContext<"/api/netzwerk/[token]">) {
  if (!fromWebsite(request)) return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { einwilligung?: unknown; daten?: unknown } | null;
  if (body?.einwilligung !== true) return NextResponse.json({ error: "Bitte stimme der Speicherung deiner Angaben zu." }, { status: 400 });
  const parsed = profileSchema.safeParse(body.daten);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  // Datenbankfeld fasst 64 KB
  if (Buffer.byteLength(JSON.stringify(parsed.data)) > 60_000) return NextResponse.json({ error: "Die Angaben sind insgesamt zu lang." }, { status: 400 });
  return NextResponse.json(await submitForm((await params).token, parsed.data));
}
