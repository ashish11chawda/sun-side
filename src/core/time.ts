// Every time the app reads or shows is Indian Standard Time, whatever zone the
// browser is in. IST is UTC+5:30 all year, so plain arithmetic is enough.

export const IST_OFFSET_MIN = 330;
const IST_OFFSET_MS = IST_OFFSET_MIN * 60_000;
export const DAY_MS = 86_400_000;

const pad = (n: number): string => String(n).padStart(2, '0');

/** The instant of "YYYY-MM-DD" + "HH:MM" on an Indian clock. */
export function istDate(date: string, time = '00:00'): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MS);
}

export interface IstParts {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24-hour */
  time: string;
  /** Minutes since midnight IST */
  minutes: number;
}

export function istParts(d: Date): IstParts {
  const s = new Date(d.getTime() + IST_OFFSET_MS);
  const hours = s.getUTCHours();
  const mins = s.getUTCMinutes();
  return {
    date: `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}-${pad(s.getUTCDate())}`,
    time: `${pad(hours)}:${pad(mins)}`,
    minutes: hours * 60 + mins,
  };
}

/** "6:05 am" on an Indian clock. */
export function formatTime(d: Date): string {
  const { minutes } = istParts(new Date(Math.round(d.getTime() / 60_000) * 60_000));
  return formatMinutes(minutes);
}

/** Minutes since midnight -> "6:05 am". */
export function formatMinutes(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${pad(m % 60)} ${h24 < 12 ? 'am' : 'pm'}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "24 Dec" for a YYYY-MM-DD string. */
export function formatDay(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "2 h 35 min" */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Whole days between two YYYY-MM-DD strings (b - a). */
export function dayDiff(a: string, b: string): number {
  return Math.round((istDate(b).getTime() - istDate(a).getTime()) / DAY_MS);
}

export function addDays(date: string, days: number): string {
  return istParts(new Date(istDate(date, '12:00').getTime() + days * DAY_MS)).date;
}
