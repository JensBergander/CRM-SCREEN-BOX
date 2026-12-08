"use client";

import Link from "next/link";
import { useTransition } from "react";
import { markSeenAction, snoozeRefreshAction } from "@/app/(app)/netzwerk-actions";
import type { networkTodos } from "@/lib/network";
import { RequestButton } from "./network-request";
import { btnQuiet } from "./ui";

type Todo = Awaited<ReturnType<typeof networkTodos>>[number];

// Startseite: neue Profile, Löschanträge, auslaufende Links, alte Preise
export function NetworkTodos({ items }: { items: Todo[] }) {
  const [pending, start] = useTransition();
  return (
    <ul>
      {items.map((t) => (
        <li key={`${t.companyId}-${t.kind}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-soft px-5 py-3.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${t.kind === "loeschen" || t.kind === "abweichung" ? "bg-danger" : t.kind === "neu" ? "bg-ok" : "bg-supplier"}`} aria-hidden="true" />
          <p className="min-w-0 flex-[1_1_240px] text-sm">
            <Link href={`/firmen/${t.companyId}#netzwerk`} className="font-semibold hover:underline">{t.name}</Link>{" "}
            <span className={t.kind === "loeschen" ? "font-semibold text-danger-ink" : "text-muted"}>{t.text}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {t.kind === "neu" && <button type="button" disabled={pending} onClick={() => start(() => markSeenAction(t.companyId))} className={btnQuiet}>Gesehen</button>}
            {t.kind === "erinnern" && <RequestButton companyId={t.companyId} name={t.name} label="Erinnern" />}
            {t.kind === "auffrischen" && (
              <>
                <RequestButton companyId={t.companyId} name={t.name} label="Neu abfragen" />
                <button type="button" disabled={pending} onClick={() => start(() => snoozeRefreshAction(t.companyId))} className={btnQuiet}>In 3 Monaten</button>
              </>
            )}
            {t.kind !== "erinnern" && t.kind !== "auffrischen" && <Link href={`/firmen/${t.companyId}#netzwerk`} className={btnQuiet}>Ansehen</Link>}
          </div>
        </li>
      ))}
    </ul>
  );
}
