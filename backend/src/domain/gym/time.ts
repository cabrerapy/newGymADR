import { demand, whole, GymDomainError } from './validation.js';
export const BUSINESS_TIME_ZONE = 'America/Asuncion' as const;
export type LocalDate = string;
export type LocalTime = string;
export type UtcInstant = string;
const fmt = new Intl.DateTimeFormat('en-GB-u-ca-iso8601-nu-latn', {
  timeZone: BUSINESS_TIME_ZONE,
  calendar: 'iso8601',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
export function localDate(value: unknown): asserts value is LocalDate {
  demand(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'INVALID_DATE');
  const [y, m, d] = value.split('-').map(Number);
  demand(y! >= 1900 && y! <= 9999, 'INVALID_DATE');
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  demand(
    date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d,
    'INVALID_DATE',
  );
}
export function localTime(value: unknown): asserts value is LocalTime {
  demand(typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value), 'INVALID_DATE');
}
export function utc(value: unknown): asserts value is UtcInstant {
  demand(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)),
    'INVALID_DATE',
  );
  demand(new Date(value).toISOString() === value, 'INVALID_DATE');
  localDate(value.slice(0, 10));
}
function parts(ms: number) {
  return Object.fromEntries(
    fmt
      .formatToParts(ms)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value]),
  );
}
function wall(p: Record<string, string>) {
  return Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
}
export function businessDate(value: UtcInstant): LocalDate {
  utc(value);
  const p = parts(Date.parse(value));
  const d = `${p.year}-${p.month}-${p.day}`;
  localDate(d);
  return d;
}
/** IANA Intl roundtrip; no fixed offset, browser-local Date parsing or implicit DST choice. */
export function localToUtc(date: LocalDate, time: LocalTime): UtcInstant {
  localDate(date);
  localTime(time);
  const [y, m, d] = date.split('-').map(Number),
    [h, min] = time.split(':').map(Number);
  const naive = Date.UTC(y!, m! - 1, d!, h!, min!);
  const offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const probe = naive + hours * 3600000;
    offsets.add(wall(parts(probe)) - probe);
  }
  const matches = [...offsets]
    .map((offset) => naive - offset)
    .filter((candidate) => {
      const p = parts(candidate);
      return (
        `${p.year}-${p.month}-${p.day}` === date &&
        `${p.hour}:${p.minute}` === time &&
        p.second === '00'
      );
    });
  if (matches.length === 0) throw new GymDomainError('NONEXISTENT_TIME');
  if (matches.length !== 1) throw new GymDomainError('AMBIGUOUS_TIME');
  const result = new Date(matches[0]!).toISOString();
  utc(result);
  return result;
}
export function addMinutes(value: UtcInstant, minutes: number): UtcInstant {
  utc(value);
  whole(minutes, 1, 1440);
  const result = new Date(Date.parse(value) + minutes * 60000).toISOString();
  utc(result);
  return result;
}
export function addDays(date: LocalDate, days: number): LocalDate {
  localDate(date);
  whole(days, 0, 3660);
  const result = new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);
  localDate(result);
  return result;
}
export function weekday(date: LocalDate): number {
  localDate(date);
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() || 7;
}
export function metadata(createdAt: UtcInstant, updatedAt: UtcInstant, version: number) {
  utc(createdAt);
  utc(updatedAt);
  whole(version, 1);
  demand(createdAt <= updatedAt, 'INVALID_DATE');
}
export function businessTime(value: UtcInstant): LocalTime {
  utc(value);
  const p = parts(Date.parse(value));
  const result = `${p.hour}:${p.minute}`;
  localTime(result);
  return result;
}
