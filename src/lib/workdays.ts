import { addDaysIso } from "./format";

// Ostersonntag (Gauß/Butcher) als YYYY-MM-DD
function easter(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${String(Math.floor(n / 31)).padStart(2, "0")}-${String((n % 31) + 1).padStart(2, "0")}`;
}

// Montag bis Freitag ohne bundesweite Feiertage
export function isWorkday(iso: string): boolean {
  const weekday = new Date(`${iso}T12:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  if (["01-01", "05-01", "10-03", "12-25", "12-26"].includes(iso.slice(5))) return false;
  const sunday = easter(Number(iso.slice(0, 4)));
  return ![-2, 1, 39, 50].some((d) => addDaysIso(sunday, d) === iso);
}

// n Werktage nach dem Datum
export function addWorkdays(iso: string, n: number): string {
  let day = iso;
  while (n > 0) {
    day = addDaysIso(day, 1);
    if (isWorkday(day)) n--;
  }
  return day;
}
