import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

// Nur die Website darf die Schnittstelle aufrufen. Der Schlüssel wird auf beiden Seiten aus demselben Geheimnis
// abgeleitet (Website: ADMIN_SECRET, hier: WEBSITE_ADMIN_SECRET), das Geheimnis selbst wird nicht übertragen.
export function fromWebsite(request: NextRequest) {
  const secret = process.env.WEBSITE_ADMIN_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update("crm-netzwerk").digest("hex"));
  const given = Buffer.from(request.headers.get("x-netzwerk-key") ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
