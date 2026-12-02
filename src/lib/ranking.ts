import "server-only";

/*
 * Google-Rankings für die Montags-Mail (Nutzer 02.12.2026: „Top 10
 * Ranking-Veränderungen, positiv wie negativ, sowie die Top 10 Positionen,
 * damit ich weiß, wie sich das Ganze bewegt“).
 *
 * Die Zahlen rechnet die Website (screen-box.de/api/ranking-bericht): Dort
 * liegen der Search-Console-Zugang und die Tracker-Filter. Geschützt mit
 * RANKING_BERICHT_KEY (gleicher Wert in beiden Projekten), nur Lesen.
 * Antwortet die Website nicht, kommt die Mail ohne diesen Teil.
 *
 * Darstellung: kleine Balken je Zeile, Länge = Plätze gewonnen bzw. verloren.
 * Blau #257de0 / Rot #ec4647, mit dem dataviz-Prüfer gegen Weiß getestet
 * (auch Farbsehschwäche); die Richtung steht zusätzlich als Zahl daneben.
 * Balken als Tabellenzellen mit bgcolor, damit auch Outlook sie zeigt.
 */

export interface RankingZeile {
  anfrage: string; anfang: number | null; ende: number | null; gewinn: number | null; impressionen: number; klicks: number
  /** 'handy': Am Computer fragt vor allem ein Programm ab, die Website zählt nur Handy-Suchen (02.12.2026) */
  quelle?: "alle" | "handy"
}
export interface RankingBericht {
  von: string
  bis: string
  kennzahlen: { gewonnen: number; verloren: number; neuAufSeite1: number; vonSeite1: number }
  gewinner: RankingZeile[]
  verlierer: RankingZeile[]
  top: RankingZeile[]
  link: string
}

const BLAU = "#257de0";
const ROT = "#ec4647";

/** Bericht holen, mit Grund, falls es nicht klappt (für /api/cron/ranking-check) */
export async function rankingAbruf(): Promise<{ bericht: RankingBericht | null; grund: string }> {
  const key = process.env.RANKING_BERICHT_KEY;
  if (!key) return { bericht: null, grund: "RANKING_BERICHT_KEY ist im CRM nicht eingetragen" };
  try {
    const res = await fetch(process.env.RANKING_BERICHT_URL ?? "https://screen-box.de/api/ranking-bericht", {
      headers: { "x-ranking-key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 401) return { bericht: null, grund: "Website lehnt den Schlüssel ab (Wert im CRM und auf screen-box.de verschieden oder auf der Website nicht gesetzt)" };
    if (!res.ok) return { bericht: null, grund: `Website antwortet mit ${res.status}` };
    return { bericht: (await res.json()) as RankingBericht, grund: "ok" };
  } catch (err) {
    return { bericht: null, grund: `Website nicht erreichbar: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function rankingBericht(): Promise<RankingBericht | null> {
  const { bericht, grund } = await rankingAbruf();
  if (!bericht) console.error("Ranking-Bericht:", grund);
  return bericht;
}

function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

const platz = (n: number | null) => (n == null ? "–" : n.toLocaleString("de-DE", { maximumFractionDigits: 1 }));
const tagDe = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("de-DE", { day: "numeric", month: "short", timeZone: "Europe/Berlin" });

/** Balken als Tabelle (Outlook kennt keine Breiten an span/div zuverlässig) */
function balken(breite: number, farbe: string) {
  const b = Math.max(3, Math.round(breite));
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="${b}" height="6" bgcolor="${farbe}" style="width:${b}px;height:6px;background:${farbe};border-radius:3px;font-size:0;line-height:0">&nbsp;</td></tr></table>`;
}

function veraenderungsTabelle(titel: string, zeilen: RankingZeile[], farbe: string) {
  if (!zeilen.length) return "";
  const max = Math.max(...zeilen.map((z) => Math.abs(z.gewinn ?? 0)), 1);
  const rows = zeilen
    .map((z) => {
      const g = z.gewinn ?? 0;
      return `<tr>
<td style="padding:7px 12px 7px 0;border-top:1px solid #e5e5ea;font-size:14px;color:#1d1d1f">${escape(z.anfrage)}<br><span style="font-size:12px;color:#6e6e73">Platz ${platz(z.anfang)} → ${platz(z.ende)}${z.quelle === "handy" ? " · am Handy" : ""}</span></td>
<td width="96" style="padding:7px 8px 7px 0;border-top:1px solid #e5e5ea;vertical-align:middle">${balken((Math.abs(g) / max) * 90, farbe)}</td>
<td width="62" align="right" style="padding:7px 0;border-top:1px solid #e5e5ea;font-size:14px;font-weight:600;color:#1d1d1f;white-space:nowrap">${g > 0 ? "▲ +" : "▼ −"}${platz(Math.abs(g))}</td>
</tr>`;
    })
    .join("");
  return `<h3 style="font-size:14px;margin:22px 0 4px;color:#1d1d1f">${titel}</h3>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${rows}</table>`;
}

function topTabelle(zeilen: RankingZeile[]) {
  if (!zeilen.length) return "";
  const rows = zeilen
    .map((z, i) => {
      // Balken: je weiter vorn, desto länger (Platz 1 = voll, Platz 10 = kurz)
      const breite = Math.max(0, (11 - Math.min(z.ende ?? 10, 10)) / 10) * 90;
      const trend =
        z.gewinn == null ? `<span style="color:${BLAU}">neu</span>` : Math.abs(z.gewinn) < 1 ? `<span style="color:#6e6e73">gleich</span>` : z.gewinn > 0 ? `<span style="color:${BLAU}">▲ +${platz(z.gewinn)}</span>` : `<span style="color:${ROT}">▼ −${platz(Math.abs(z.gewinn))}</span>`;
      return `<tr>
<td width="26" style="padding:7px 0;border-top:1px solid #e5e5ea;font-size:13px;color:#6e6e73">${i + 1}.</td>
<td style="padding:7px 12px 7px 0;border-top:1px solid #e5e5ea;font-size:14px;color:#1d1d1f">${escape(z.anfrage)}<br><span style="font-size:12px;color:#6e6e73">${z.impressionen.toLocaleString("de-DE")} Impressionen · ${z.klicks} Klicks · ${trend}${z.quelle === "handy" ? " · am Handy" : ""}</span></td>
<td width="96" style="padding:7px 8px 7px 0;border-top:1px solid #e5e5ea;vertical-align:middle">${balken(breite, BLAU)}</td>
<td width="62" align="right" style="padding:7px 0;border-top:1px solid #e5e5ea;font-size:14px;font-weight:600;color:#1d1d1f;white-space:nowrap">Platz ${platz(z.ende)}</td>
</tr>`;
    })
    .join("");
  return `<h3 style="font-size:14px;margin:22px 0 4px;color:#1d1d1f">Beste Positionen jetzt</h3>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${rows}</table>`;
}

export function rankingHtml(r: RankingBericht) {
  const k = r.kennzahlen;
  const kachel = (zahl: number, text: string, farbe: string) =>
    `<td width="25%" style="padding:10px 12px;border:1px solid #e5e5ea;border-radius:10px;background:#fafafa"><span style="display:block;font-size:22px;font-weight:700;color:#1d1d1f">${zahl}</span><span style="font-size:12px;color:#6e6e73"><span style="color:${farbe}">●</span> ${text}</span></td>`;
  return `<h2 style="font-size:16px;margin:32px 0 4px;color:#1d1d1f">Google-Rankings</h2>
<p style="font-size:13px;color:#6e6e73;margin:0 0 12px">${tagDe(r.von)} bis ${tagDe(r.bis)}: die ersten zwei Wochen gegen die letzten zwei. Nur echte Suchen mit Leistung oder Ort, ohne Tracker. „Am Handy“: Am Computer fragt bei diesem Begriff vor allem ein Programm ab, gezählt sind nur Handy-Suchen.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="6" border="0" style="border-collapse:separate;margin:0 -6px"><tr>
${kachel(k.gewonnen, "Plätze gewonnen", BLAU)}${kachel(k.verloren, "Plätze verloren", ROT)}${kachel(k.neuAufSeite1, "neu auf Seite 1", BLAU)}${kachel(k.vonSeite1, "von Seite 1 gerutscht", ROT)}
</tr></table>
${veraenderungsTabelle("Größte Gewinner", r.gewinner, BLAU)}
${veraenderungsTabelle("Größte Verlierer", r.verlierer, ROT)}
${topTabelle(r.top)}
<p style="font-size:13px;margin:14px 0 0"><a href="${r.link}" style="color:${BLAU}">Verlauf im Admin ansehen</a></p>`;
}
