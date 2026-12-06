// Pure UTC date helpers for the calendar widget. Dates are "YYYY-MM-DD" strings,
// so the local timezone never shifts a day.

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export interface Ymd {
  y: number;
  m: number; // 0-11
  d: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function parseYmd(s: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

export function formatYmd({ y, m, d }: Ymd): string {
  return `${y}-${pad(m + 1)}-${pad(d)}`;
}

/** Normalizes overflowing values (e.g. day 0 or month 12) through Date.UTC. */
export function makeYmd(y: number, m: number, d: number): Ymd {
  const t = new Date(Date.UTC(y, m, d));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate() };
}

export function addDays(s: string, days: number): string {
  const p = parseYmd(s)!;
  return formatYmd(makeYmd(p.y, p.m, p.d + days));
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

/** Same day in another month, clamped to that month's length (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(s: string, months: number): string {
  const p = parseYmd(s)!;
  const first = makeYmd(p.y, p.m + months, 1);
  return formatYmd({ ...first, d: Math.min(p.d, daysInMonth(first.y, first.m)) });
}

/** 6 weeks x 7 days starting on Monday, covering the given month. */
export function monthGrid(y: number, m: number): { date: string; inMonth: boolean }[] {
  const first = new Date(Date.UTC(y, m, 1));
  const offset = (first.getUTCDay() + 6) % 7; // Monday = 0
  return Array.from({ length: 42 }, (_, i) => {
    const day = makeYmd(y, m, 1 - offset + i);
    return { date: formatYmd(day), inMonth: day.m === m && day.y === y };
  });
}

/** Weekday with Monday = 0. */
export function weekday(s: string): number {
  const p = parseYmd(s)!;
  return (new Date(Date.UTC(p.y, p.m, p.d)).getUTCDay() + 6) % 7;
}

/** ISO strings compare correctly as text. */
export function clampDate(s: string, min?: string, max?: string): string {
  if (min && s < min) return min;
  if (max && s > max) return max;
  return s;
}

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** "1 Jan 2025" */
export function displayDate(s: string): string {
  const p = parseYmd(s);
  if (!p) return "";
  return `${p.d} ${MONTHS[p.m].slice(0, 3)} ${p.y}`;
}

/** "Wednesday, 1 January 2025" for screen readers. */
export function longDate(s: string): string {
  const p = parseYmd(s)!;
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return `${names[new Date(Date.UTC(p.y, p.m, p.d)).getUTCDay()]}, ${p.d} ${MONTHS[p.m]} ${p.y}`;
}
