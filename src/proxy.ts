import { NextResponse, type NextRequest } from "next/server";

// Schnelle Vorprüfung: ohne Sitzungs-Cookie direkt zum Login.
// Die eigentliche Prüfung passiert in getCurrentUser().
export function proxy(request: NextRequest) {
  if (!request.cookies.has("crm_session")) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  // api/cron und api/teilen (iPhone-Kurzbefehl) und api/netzwerk (Formular auf screen-box.de) prüfen selbst einen geheimen Schlüssel
  matcher: ["/((?!login|api/auth|api/cron|api/teilen|api/netzwerk|_next|favicon.ico|robots.txt).*)"],
};
