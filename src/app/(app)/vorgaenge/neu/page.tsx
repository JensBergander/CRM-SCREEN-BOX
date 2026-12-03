import { todayIso } from "@/lib/format";
import { companyOptions, contactOptions, getActivity, getMail, peopleOfActivities } from "@/lib/queries";
import { DealForm } from "@/components/deal-form";
import { RatingHint } from "@/components/rating-hint";
import { PageHeader } from "@/components/ui";
import { BackButton } from "@/components/back-button";

export default async function NewDealPage({ searchParams }: PageProps<"/vorgaenge/neu">) {
  const params = await searchParams;
  const quick = params.schnell === "1";
  const [companies, mailRow, note] = await Promise.all([
    companyOptions(true),
    params.mail ? getMail(Number(params.mail)) : Promise.resolve(null),
    params.notiz ? getActivity(Number(params.notiz)) : Promise.resolve(null),
  ]);
  const presetId = mailRow?.mail.companyId
    ? String(mailRow.mail.companyId)
    : note?.companyId
      ? String(note.companyId)
      : params.firma;
  const preset = companies.find((c) => String(c.id) === presetId) ?? null;
  const fromMail = mailRow
    ? { id: mailRow.mail.id, subject: mailRow.mail.subject ?? "", from: mailRow.mail.fromName ?? mailRow.mail.fromAddress ?? "" }
    : null;
  // WhatsApp mit Absender beginnt mit „Name:“ – dann ist die zweite Zeile der Anfang der Nachricht
  const noteLines = note?.body.split("\n") ?? [];
  const firstLine = note?.type === "whatsapp" && noteLines.length > 1 && noteLines[0].endsWith(":") ? noteLines[1] : noteLines[0];
  const fromNote = note ? { id: note.id, title: (firstLine ?? "").slice(0, 200) } : null;

  // Ansprechpartner vorauswählen: Absender der Mail, sonst die (einzige) Person der Notiz, sonst den einzigen Kontakt der Firma
  const contacts = preset ? await contactOptions(preset.id) : [];
  const notePeople = note ? (await peopleOfActivities([note.id]))[note.id] ?? [] : [];
  const fromPerson = notePeople.length === 1 ? contacts.find((c) => c.personId === notePeople[0].id)?.id : undefined;
  const contactId =
    (mailRow?.mail.contactId && contacts.some((c) => c.id === mailRow.mail.contactId) ? mailRow.mail.contactId : undefined) ??
    fromPerson ??
    (contacts.length === 1 ? contacts[0].id : null);

  return (
    <div className="flex flex-col gap-6">
      <BackButton fallback="/vorgaenge" label="Vorgänge" />
      <PageHeader
        area="vorgaenge"
        title={quick ? "Neuer Auftrag" : "Neuer Vorgang"}
        sub={
          fromMail
            ? `Aus der Mail „${fromMail.subject}“ von ${fromMail.from}`
            : fromNote
              ? `Aus der ${note?.type === "whatsapp" ? "WhatsApp-Nachricht" : "Notiz"} „${fromNote.title}“`
              : quick
              ? "Startet direkt als „Beauftragt“, ohne Angebot, z. B. nach einem Anruf"
              : "Anfrage, Angebot oder Auftrag erfassen"
        }
      />
      {preset && <RatingHint companyId={preset.id} />}
      <DealForm companies={companies} preset={preset} quick={quick} today={todayIso()} fromMail={fromMail} fromNote={fromNote} contacts={contacts} contactId={contactId} />
    </div>
  );
}
