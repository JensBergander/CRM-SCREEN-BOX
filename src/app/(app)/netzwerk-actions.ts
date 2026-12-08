"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { blockRequest, deleteProfile, deleteSupplier, ensureRequest, extendRequest, formUrl, markSeen, markSent, removeService, requestDraft, resolveChange, saveManualRates, sendNetworkMail, setArchived, snoozeRefresh, type Change } from "@/lib/network";
import type { ServiceData } from "@/lib/network-fields";

// Freelancer-Netzwerk: Anfragen, Profile und Preise
export type Draft = Awaited<ReturnType<typeof requestDraft>>;
const id = z.number().int().positive();

// Link bereitstellen und Textvorschlag holen; verschickt wird erst mit „Senden“
export async function prepareRequestAction(companyId: number): Promise<Draft> {
  await getCurrentUser();
  return requestDraft(id.parse(companyId), await ensureRequest(companyId));
}

const mail = z.object({
  to: z.string().trim().pipe(z.email("Bitte eine gültige E-Mail-Adresse eintragen.")),
  subject: z.string().trim().min(1, "Bitte einen Betreff eintragen.").max(255),
  body: z.string().trim().min(1, "Der Text ist leer.").max(10_000),
});
export async function sendRequestAction(draft: { id: number; url: string }, input: { to: string; subject: string; body: string }): Promise<{ error?: string }> {
  await getCurrentUser();
  const parsed = mail.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!parsed.data.body.includes(draft.url)) return { error: "Im Text fehlt der Link." };
  try {
    await sendNetworkMail(parsed.data.to, parsed.data.subject, parsed.data.body);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Die Mail konnte nicht gesendet werden." };
  }
  await markSent(id.parse(draft.id));
  refresh();
  return {};
}

export async function linkCopiedAction(requestId: number) {
  await getCurrentUser();
  await markSent(id.parse(requestId));
  refresh();
}
export async function extendRequestAction(requestId: number) {
  await getCurrentUser();
  await extendRequest(id.parse(requestId));
  refresh();
}
export async function blockRequestAction(requestId: number) {
  await getCurrentUser();
  await blockRequest(id.parse(requestId));
  refresh();
}

// Eigenes Profil („Du selbst“): dasselbe Formular, ohne Firma
export async function openOwnFormAction(): Promise<string> {
  await getCurrentUser();
  return formUrl((await ensureRequest(null)).token);
}

export async function resolveChangeAction(companyId: number, field: Change["field"], accept: boolean) {
  await getCurrentUser();
  await resolveChange(id.parse(companyId), field, accept);
  refresh();
}
export async function markSeenAction(companyId: number) {
  await getCurrentUser();
  await markSeen(id.parse(companyId));
  refresh();
}
export async function snoozeRefreshAction(companyId: number) {
  await getCurrentUser();
  await snoozeRefresh(id.parse(companyId));
  refresh();
}
export async function setArchivedAction(companyId: number, archived: boolean) {
  await getCurrentUser();
  await setArchived(id.parse(companyId), archived);
  refresh();
}
export async function deleteProfileAction(companyId: number, withSupplier: boolean) {
  await getCurrentUser();
  if (withSupplier) {
    await deleteSupplier(id.parse(companyId));
    redirect("/lieferanten?ansicht=netzwerk");
  }
  await deleteProfile(id.parse(companyId));
  refresh();
}

// Preise aus einer Mail: eine Leistung mit ihren festen Feldern und eigenen Zeilen
const amount = z.number().positive().max(100_000);
const manual = z.object({
  key: z.string().trim().min(1).max(120),
  preise: z.record(z.string(), amount),
  eigene: z.array(z.object({ text: z.string().trim().min(1).max(120), preis: amount, einheit: z.string().trim().max(40).optional() })).max(15),
  tagStunden: z.number().min(1).max(16).optional(),
  preisNotiz: z.string().trim().max(1000).optional(),
});
export async function saveManualRatesAction(companyId: number, input: ServiceData & { tagStunden?: number; preisNotiz?: string }): Promise<{ error?: string }> {
  await getCurrentUser();
  const parsed = manual.safeParse(input);
  if (!parsed.success) return { error: "Bitte die Preise prüfen: nur Zahlen größer als 0, eigene Zeilen mit Namen." };
  const { tagStunden, preisNotiz, ...service } = parsed.data;
  if (!Object.keys(service.preise).length && !service.eigene.length) return { error: "Bitte mindestens einen Preis eintragen." };
  await saveManualRates(id.parse(companyId), { leistungen: [service], tagStunden, preisNotiz: preisNotiz || undefined });
  refresh();
  return {};
}

export async function removeServiceAction(companyId: number, key: string) {
  await getCurrentUser();
  await removeService(id.parse(companyId), z.string().min(1).max(120).parse(key));
  refresh();
}
