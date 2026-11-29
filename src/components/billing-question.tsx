"use client";

import { useState, useTransition } from "react";
import { setBillingCompanyAction } from "@/app/(app)/actions";
import { btnPrimary, btnQuiet } from "./ui";

type Elsewhere = { number: string; type: string; companyId: number; companyName: string };

// Eingetragene Belegnummer gehört in Lexware zu einer anderen Firma: als Subunternehmer gearbeitet?
// Nichts wird geraten, erst die Antwort stellt „Rechnung an“ um.
export function BillingQuestion({ dealId, customer, items }: { dealId: number; customer: string; items: Elsewhere[] }) {
  const [pending, start] = useTransition();
  const [declined, setDeclined] = useState(false);
  const first = items[0];
  if (!first) return null;
  const kind = first.type === "invoice" ? "Rechnung" : "Angebot";

  if (declined) {
    return (
      <p className="px-5 py-4 text-sm">
        Dann gehört {kind} {first.number} nicht zu diesem Vorgang. Bitte die Nummer unten unter „Details“ korrigieren.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <p className="text-sm">
        {kind} {first.number} ist in Lexware an <strong>{first.companyName}</strong> gestellt, nicht an {customer}. Hast du als Subunternehmer für{" "}
        {first.companyName} gearbeitet?
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => start(() => setBillingCompanyAction(dealId, first.companyId))}
          className={btnPrimary}
        >
          {pending ? "Speichert …" : `Ja, Rechnung an ${first.companyName}`}
        </button>
        <button type="button" disabled={pending} onClick={() => setDeclined(true)} className={btnQuiet}>
          Nein, falsche Nummer
        </button>
      </div>
    </div>
  );
}
