"use client";

import { useRef, useState, useTransition } from "react";
import { Check, Copy, Send, X } from "lucide-react";
import { linkCopiedAction, openOwnFormAction, prepareRequestAction, sendRequestAction, type Draft } from "@/app/(app)/netzwerk-actions";
import { btnPrimary, btnQuiet, btnSecondary, Field, FormError, Input, Textarea } from "./ui";

// „Profil anfragen“ / „Erinnern“: Text prüfen, dann senden oder nur den Link kopieren
export function RequestButton({ companyId, name, label, primary = false }: { companyId: number; name: string; label: string; primary?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [done, setDone] = useState<"gesendet" | "kopiert" | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const open = () =>
    start(async () => {
      setError(undefined);
      setDone(null);
      setDraft(await prepareRequestAction(companyId));
      dialog.current?.showModal();
    });
  const send = () =>
    start(async () => {
      const result = await sendRequestAction(draft!, draft!);
      setError(result.error);
      if (!result.error) setDone("gesendet");
    });
  const copy = () =>
    start(async () => {
      try {
        await navigator.clipboard.writeText(draft!.url);
      } catch {
        setError("Kopieren hat nicht geklappt. Bitte den Link aus dem Text kopieren.");
        return;
      }
      setError(undefined);
      if (done !== "kopiert") await linkCopiedAction(draft!.id);
      setDone("kopiert");
    });

  return (
    <>
      <button type="button" onClick={open} disabled={pending} className={primary ? btnPrimary : btnQuiet}>{label}</button>
      <dialog ref={dialog} aria-label={`${label}: ${name}`} className="m-auto w-[min(620px,calc(100vw-16px))] rounded-3xl bg-surface p-0 text-ink shadow-2xl backdrop:bg-black/40">
        {draft && (
          <div className="flex max-h-[90dvh] flex-col">
            <div className="flex items-start gap-3 py-4 pl-6 pr-4">
              <div className="min-w-0 flex-1 pt-1">
                <h2 className="text-base font-bold">{draft.reminder ? "Erinnern" : "Profil anfragen"}</h2>
                <p className="text-sm text-muted">{name} · Link gilt bis {draft.expires}</p>
              </div>
              <button type="button" onClick={() => dialog.current?.close()} aria-label="Schließen" className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-bg hover:text-ink">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {done === "gesendet" ? (
              <p role="status" className="flex items-center gap-2 px-6 pb-8 pt-2 text-sm">
                <Check size={18} className="text-ok" aria-hidden="true" /> Gesendet an {draft.to}. Die Mail liegt in Outlook unter „Gesendet“.
              </p>
            ) : (
              <>
                <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 pb-4">
                  <Field label="An"><Input type="email" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} placeholder="name@beispiel.de" /></Field>
                  <Field label="Betreff"><Input value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></Field>
                  <Field label="Text" hint="Deine Signatur kommt automatisch darunter."><Textarea rows={15} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} className="resize-y font-normal" /></Field>
                  <FormError message={error} />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft px-6 py-3">
                  <button type="button" onClick={copy} disabled={pending} className={btnSecondary}>
                    {done === "kopiert" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {done === "kopiert" ? "Link kopiert" : "Link kopieren"}
                  </button>
                  <button type="button" onClick={send} disabled={pending} className={btnPrimary}>
                    <Send size={16} aria-hidden="true" /> {pending ? "Moment …" : "Senden"}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}

// Eigene Sätze: öffnet dein Formular auf screen-box.de
export function OwnRatesButton({ filled }: { filled: boolean }) {
  const [url, setUrl] = useState("");
  const [pending, start] = useTransition();
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className={btnPrimary}>Formular öffnen</a>
  ) : (
    <button type="button" disabled={pending} onClick={() => start(async () => setUrl(await openOwnFormAction()))} className={btnQuiet}>
      {pending ? "Moment …" : filled ? "Eigene Sätze ändern" : "Eigene Sätze eintragen"}
    </button>
  );
}
