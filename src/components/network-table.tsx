import Link from "next/link";
import { dateDe } from "@/lib/format";
import { distanceKm, type NetworkEntry, type NetworkOverview } from "@/lib/network";
import { isOwnService, LEVELS, price, serviceByKey, serviceName, splitTags, taxMissing, type PriceField, type ProfileData } from "@/lib/network-fields";
import { Stars } from "./rating";
import { Badge, Card, Empty, Money } from "./ui";

type Company = { id: number; name: string; city: string | null; rating: number | null; tags: string | null };

// Dieselben Kategorien wie oben im Filter; bei „Sonstiges“ steht, was gemeint ist
const servicesOf = (tags: string | null, data?: ProfileData) => {
  const own = data?.leistungen ?? [];
  const list = splitTags(tags);
  return (list.length ? list : own.map((s) => s.key)).map((t) => { const s = own.find((x) => x.key === t); return s ? serviceName(s) : t; }).join(", ");
};

const NO_ENTRY: NetworkEntry = { archived: false };

function PriceCell({ data, service, field }: { data?: ProfileData; service: string; field: PriceField }) {
  const value = data?.leistungen.find((s) => s.key === service)?.preise[field.key];
  if (value === undefined) return <span className="text-muted">–</span>;
  return (
    <>
      <Money className="font-semibold">{price(value)}</Money>
      {field.unit === "tag" && (
        <span className="block text-xs text-muted">{data?.tagStunden ? <><Money>{price(Math.round(value / data.tagStunden))}</Money> / Std. bei {String(data.tagStunden).replace(".", ",")} Std.</> : "Stunden unbekannt"}</span>
      )}
    </>
  );
}

// Alle Lieferanten mit Kategorie, dazu jeder mit Profil oder offener Anfrage. Mit gewählter Kategorie stehen deren Preise als Spalten daneben.
export function NetworkTable({ rows, overview, tag, params }: { rows: Company[]; overview: NetworkOverview; tag?: string; params: Record<string, string | string[] | undefined> }) {
  const { byCompany, self } = overview;
  const archive = params.archiv === "1";
  const service = tag ? serviceByKey(tag) : undefined;
  const sort = typeof params.sort === "string" ? params.sort : "name";

  const all = rows.flatMap((c) => {
    const n = byCompany.get(c.id) ?? (c.tags ? NO_ENTRY : null);
    if (!n) return [];
    const data = n.profile?.data;
    return [{ ...c, ...n, data, km: distanceKm(data?.plz, data?.land) }];
  });
  const archived = all.filter((r) => r.archived).length;
  const value = (r: (typeof all)[number]) => {
    if (sort === "entfernung") return r.km;
    return (service && r.data?.leistungen.find((s) => s.key === service.key)?.preise[sort]) ?? null;
  };
  const list = all
    .filter((r) => r.archived === archive)
    .sort((a, b) => (sort === "name" ? 0 : (value(a) ?? Infinity) - (value(b) ?? Infinity) || 0) || a.name.localeCompare(b.name, "de"));

  const href = (next: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ansicht: "netzwerk", kategorie: tag, q: typeof params.q === "string" ? params.q : undefined, sort: sort === "name" ? undefined : sort, archiv: archive ? "1" : undefined, ...next })) if (v) p.set(k, v);
    return `/lieferanten?${p}`;
  };
  const head = (key: string, label: string) => (
    <th key={key} scope="col" aria-sort={sort === key ? "ascending" : undefined} className="whitespace-nowrap px-3 py-2 text-left font-semibold">
      <Link href={href({ sort: key === "name" ? undefined : key })} className={`inline-flex min-h-8 items-center hover:text-ink ${sort === key ? "text-ink" : ""}`}>{label}{sort === key && " ↑"}</Link>
    </th>
  );
  const updated = (at: Date) => dateDe(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(at));

  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted">
            <tr>
              {head("name", "Name")}
              {service ? service.prices.map((p) => head(p.key, p.short)) : <th scope="col" className="px-3 py-2 text-left font-semibold">Leistungen</th>}
              {head("entfernung", "Entfernung")}
              <th scope="col" className="px-3 py-2 text-left font-semibold">Stand</th>
            </tr>
          </thead>
          <tbody>
            {service && !archive && isOwnService(service.key, self?.data) && (
              <tr className="border-t border-line-soft bg-bg align-top">
                <th scope="row" className="px-3 py-3 text-left font-semibold">
                  Du selbst
                  {!self?.data.leistungen.some((s) => s.key === service.key) && <Link href="/einstellungen" className="block text-xs font-normal text-muted underline">Sätze eintragen</Link>}
                </th>
                {service.prices.map((p) => <td key={p.key} className="whitespace-nowrap px-3 py-3 tabular-nums"><PriceCell data={self?.data} service={service.key} field={p} /></td>)}
                <td className="px-3 py-3" />
                <td className="px-3 py-3 text-xs text-muted">{self && updated(self.updatedAt)}</td>
              </tr>
            )}
            {list.map((r) => {
              const own = service && r.data?.leistungen.find((s) => s.key === service.key);
              return (
                <tr key={r.id} className="border-t border-line-soft align-top">
                  <th scope="row" className="min-w-[180px] px-3 py-3 text-left font-normal">
                    <Link href={`/firmen/${r.id}#netzwerk`} className="font-semibold hover:underline">{r.name}</Link>
                    {r.data?.vorname && <span className="block text-xs text-muted">{[r.data.vorname, r.data.nachname].filter(Boolean).join(" ")}</span>}
                    {own?.niveau && <span className="block text-xs text-muted">{LEVELS[own.niveau]}{own.jahre !== undefined && `, ${own.jahre} J.`}</span>}
                    {r.rating !== null && <Stars value={r.rating} />}
                  </th>
                  {service ? (
                    service.prices.map((p) => <td key={p.key} className="whitespace-nowrap px-3 py-3 tabular-nums"><PriceCell data={r.data} service={service.key} field={p} /></td>)
                  ) : (
                    <td className="px-3 py-3">{servicesOf(r.tags, r.data) || <span className="text-muted">–</span>}</td>
                  )}
                  <td className="whitespace-nowrap px-3 py-3">{r.km !== null ? `${r.km} km` : <span className="text-muted">–</span>}<span className="block text-xs text-muted">{r.data?.ort ?? r.city}</span></td>
                  <td className="whitespace-nowrap px-3 py-3 text-xs text-muted">
                    {r.profile ? updated(r.profile.updatedAt) : "noch kein Profil"}
                    <span className="mt-1 flex flex-wrap gap-1">
                      {r.request && <Badge tone="supplier">angefragt</Badge>}
                      {r.data && taxMissing(r.data) && <Badge tone="danger">Steuernummer fehlt</Badge>}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.length === 0 && <Empty>{archive ? "Niemand archiviert." : "Hier ist noch niemand. Gib einem Lieferanten eine Kategorie oder klicke bei ihm auf „Profil anfragen“."}</Empty>}
      <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line-soft px-5 py-3 text-xs text-muted">
        <span>Preise netto. Entfernung: Luftlinie ab Aschaffenburg.{!service && " Wähle oben eine Kategorie, um Preise zu vergleichen."}</span>
        {(archived > 0 || archive) && <Link href={href({ archiv: archive ? undefined : "1" })} className="underline">{archive ? "Zurück zum Netzwerk" : `Archivierte (${archived})`}</Link>}
      </p>
    </Card>
  );
}
