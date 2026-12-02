import { statSync } from "node:fs";
import { NS_PER_MS } from "./common.js";

// Times as the Python converter writes and reads them. parseIsoMs reads only the
// form toISOString() of pi, pi-web and opencode and iso_ms() of the converter write;
// the other forms datetime.fromisoformat accepts are a difference of the environment
// and give undefined.
const ISO_STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/u;

export function isoMs(momentMs: number): string {
  const moment = new Date(momentMs);
  const year = moment.getUTCFullYear();
  if (!(year >= 1 && year <= 9999)) {
    throw new RangeError(`year ${String(year)} is out of range`);
  }
  // strftime("%Y") of Python does not pad years before 1000, toISOString() does.
  return `${String(year)}${moment.toISOString().slice(4)}`;
}

export function nowIso(): string {
  return isoMs(Date.now());
}

export function mtimeIso(path: string): string {
  const ns = statSync(path, { bigint: true }).mtimeNs;
  const ms = ns / NS_PER_MS - (ns % NS_PER_MS < 0n ? 1n : 0n);
  return isoMs(Number(ms));
}

export function parseIsoMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = ISO_STAMP.exec(value);
  if (match === null) return undefined;
  const [y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0, ms = 0] = match.slice(1).map(Number);
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return undefined;
  if (h > 23 || mi > 59 || s > 59) return undefined;
  // Whole milliseconds of four-digit years are exact in a double, and so is
  // round(timestamp() * 1000) of Python for them.
  return ((daysFromCivil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + s * 1000 + ms;
}

export function laterStamp(current?: string, stamp?: string): string | undefined {
  // The later of two entry times: a file gets the time of its latest entry.
  const moment = parseIsoMs(stamp);
  if (moment === undefined) return current;
  const known = parseIsoMs(current);
  return known === undefined || moment >= known ? stamp : current;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's algorithm);
// Date.UTC maps the years 0-99 to 1900-1999.
function daysFromCivil(year: number, month: number, day: number): number {
  const shifted = month <= 2 ? year - 1 : year;
  const era = Math.floor(shifted / 400);
  const yearOfEra = shifted - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const leapDays = Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100);
  const dayOfEra = yearOfEra * 365 + leapDays + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}
