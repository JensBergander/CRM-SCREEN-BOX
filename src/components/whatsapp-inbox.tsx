"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { FolderPlus, MessageCircle, X } from "lucide-react";
import { assignWhatsappAction, ignoreWhatsappAction } from "@/app/(app)/actions";
import { relativeTime, whenDe } from "@/lib/format";
import type { WhatsappRow } from "@/lib/queries";
import { btnPrimary, btnQuiet, Empty, FormError, Input, Select } from "./ui";

type Company = { id: number; name: string };
type DealOption = { id: number; title: string; companyId: number };

// Per iPhone-Kurzbefehl geteilte WhatsApp-Nachrichten: Firma (und optional laufenden Vorgang) wählen
export function WhatsappList({ rows, companies, deals }: { rows: WhatsappRow[]; companies: Company[]; deals: DealOption[] }) {
  if (!rows.length) {
    return <Empty>Noch keine WhatsApp-Nachrichten. Teile eine Nachricht auf dem iPhone mit dem Kurzbefehl „An CRM“.</Empty>;
  }
  return (
    <ul>
      {rows.map((row) => (
        <WhatsappItem key={row.message.id} row={row} companies={companies} deals={deals} />
      ))}
    </ul>
  );
}

function WhatsappItem({ row, companies, deals }: { row: WhatsappRow; companies: Company[]; deals: DealOption[] }) {
  const m = row.message;
  const router = useRouter();
  const listId = useId();
  const [name, setName] = useState("");
  const [dealId, setDealId] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const company = companies.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
  const companyDeals = company ? deals.filter((d) => d.companyId === company.id) : [];

  const assign = (thenNewDeal: boolean) => {
    if (!company) return setError("Bitte eine Firma aus der Liste wählen.");
    setError(undefined);
    start(async () => {
      const result = await assignWhatsappAction(m.id, company.id, thenNewDeal ? null : Number(dealId) || null);
      if (result.error) return setError(result.error);
      if (thenNewDeal && result.activityId) router.push(`/vorgaenge/neu?notiz=${result.activityId}`);
    });
  };

  return (
    <li className="border-t border-line-soft px-5 py-4">
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <MessageCircle size={13} aria-hidden="true" />
        WhatsApp{m.sender && <> von <span className="font-semibold text-ink">{m.sender}</span></>}{m.sentAt && <> · geschrieben {whenDe(m.sentAt)}</>} · geteilt {relativeTime(m.receivedAt)}
      </p>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.body}</p>

      {m.status === "zugeordnet" && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          Zugeordnet: <Link href={`/firmen/${m.companyId}`} className="font-semibold hover:underline">{row.companyName}</Link>
          {row.dealTitle ? (
            <Link href={`/vorgaenge/${row.dealId}`} className="inline-flex min-h-6 items-center rounded-full bg-ink px-2.5 text-[11px] font-semibold text-surface">{row.dealTitle}</Link>
          ) : (
            m.activityId && (
              <Link href={`/vorgaenge/neu?notiz=${m.activityId}`} className={btnQuiet}>
                <FolderPlus size={14} aria-hidden="true" /> Vorgang daraus
              </Link>
            )
          )}
        </p>
      )}

      {m.status === "ignoriert" && (
        <p className="mt-2 text-xs text-muted">
          Ignoriert ·{" "}
          <button type="button" disabled={pending} onClick={() => start(() => ignoreWhatsappAction(m.id, false))} className="font-semibold underline-offset-2 hover:underline">
            wieder öffnen
          </button>
        </p>
      )}

      {m.status === "neu" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="min-w-0 flex-[1_1_200px]">
            <span className="sr-only">Firma</span>
            <Input
              list={listId}
              value={name}
              onChange={(e) => { setName(e.target.value); setDealId(""); }}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), assign(false))}
              placeholder="Firma suchen"
              autoComplete="off"
            />
          </label>
          <datalist id={listId}>
            {companies.map((c) => (
              <option key={c.id} value={c.name.trim()} />
            ))}
          </datalist>
          {companyDeals.length > 0 && (
            <label className="min-w-0 flex-[1_1_200px]">
              <span className="sr-only">Vorgang</span>
              <Select value={dealId} onChange={(e) => setDealId(e.target.value)}>
                <option value="">ohne Vorgang</option>
                {companyDeals.map((d) => (
                  <option key={d.id} value={d.id}>{d.title}</option>
                ))}
              </Select>
            </label>
          )}
          <button type="button" disabled={pending} onClick={() => assign(false)} className={btnPrimary}>{pending ? "Ordnet zu …" : "Zuordnen"}</button>
          <button type="button" disabled={pending} onClick={() => assign(true)} className={btnQuiet}>
            <FolderPlus size={14} aria-hidden="true" /> Neuer Vorgang daraus
          </button>
          <button type="button" disabled={pending} onClick={() => start(() => ignoreWhatsappAction(m.id))} className={btnQuiet}>
            <X size={14} aria-hidden="true" /> Ignorieren
          </button>
          {error && <FormError message={error} />}
        </div>
      )}
    </li>
  );
}
