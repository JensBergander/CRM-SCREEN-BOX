import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { openForm } from "@/lib/network";
import { fromWebsite } from "@/lib/network-auth";
import { COUNTRIES } from "@/lib/network-fields";
import { autocomplete, placeDetails, placesEnabled, takeForForm } from "@/lib/places";

const sitzung = z.string().regex(/^[\w-]{8,64}$/);
const body = z.union([z.object({ sitzung, placeId: z.string().regex(/^[\w-]{5,300}$/) }), z.object({ sitzung, suche: z.string().trim().min(4).max(200) })]);

// Adressvorschläge im Profilformular, nur mit gültigem persönlichem Link. Ohne Google bleibt die Liste leer.
export async function POST(request: NextRequest, { params }: RouteContext<"/api/netzwerk/[token]/adresse">) {
  if (!fromWebsite(request)) return NextResponse.json({ error: "nicht erlaubt" }, { status: 401 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "ungültig" }, { status: 400 });
  if ((await openForm((await params).token)).status !== "ok") return NextResponse.json({ error: "Link ungültig" }, { status: 400 });
  const d = parsed.data;
  const allowed = placesEnabled() && (await takeForForm());
  if ("suche" in d) return NextResponse.json({ vorschlaege: (allowed && (await autocomplete(d.suche, d.sitzung, true))) || [] });
  const place = allowed ? await placeDetails(d.placeId, d.sitzung, "") : null;
  return NextResponse.json({
    adresse: place && { strasse: place.street, plz: place.zip, ort: place.city, land: place.country && place.country in COUNTRIES ? place.country : "XX" },
  });
}
