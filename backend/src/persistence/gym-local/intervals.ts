import {
  GetItemCommand,
  type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";
import { demand, id } from "../../domain/gym/validation.js";
import { utc } from "../../domain/gym/time.js";
import type {
  ClassOccurrence,
  CoachAssignment,
} from "../../domain/gym/models.js";
import {
  sendGym,
  LocalGymDatabase,
  GYM_TABLE,
  GymStorageError,
  type Row,
} from "./database.js";
import { key, record, parse, put, rowId, stable } from "./codec.js";
export interface Interval {
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
}
export const MAX_INTERVALS = 64;
export function coachDays(o: ClassOccurrence) {
  if (o.status !== "scheduled") return [];
  const end = Date.parse(o.endsAt) - 1;
  const days = [];
  for (
    let t = Date.parse(o.startsAt.slice(0, 10) + "T00:00:00.000Z");
    t <= end;
    t += 86400000
  )
    days.push(
      key(
        o.gymId,
        "META",
        `GYM#${o.gymId}#COACH_DAY#${o.coachUserId}#${new Date(t).toISOString().slice(0, 10)}`,
      ),
    );
  demand(days.length <= 2);
  return days;
}
export function assignmentBucket(a: CoachAssignment) {
  return key(
    a.gymId,
    "META",
    `GYM#${a.gymId}#ASSIGN_FENCE#${a.targetKind}#${a.targetId}#${a.coachUserId}`,
  );
}
export function interval(a: CoachAssignment): Interval {
  return {
    id: a.id,
    startsAt: a.validFrom,
    endsAt: a.validUntil ?? "9999-12-31T23:59:59.999Z",
  };
}
export function readBucket(
  item: Row | undefined,
  at: Row,
): { version: number; intervals: Interval[] } {
  if (!item) return { version: 0, intervals: [] };
  try {
    const parsed = parse(item, at, "gym-intervals-v1");
    const data = parsed.data as { intervals: Interval[] };
    demand(
      data &&
        Object.keys(data).length === 1 &&
        Array.isArray(data.intervals) &&
        data.intervals.length <= MAX_INTERVALS,
    );
    const seen = new Set<string>();
    for (const r of data.intervals) {
      demand(
        Object.keys(r).length === 3 &&
          typeof r.id === "string" &&
          r.id.length <= 128 &&
          !seen.has(r.id),
      );
      seen.add(r.id);
      id(r.id);
      utc(r.startsAt);
      utc(r.endsAt);
      demand(r.startsAt < r.endsAt);
    }
    for (let i = 0; i < data.intervals.length; i++)
      for (const other of data.intervals.slice(i + 1)) {
        const current = data.intervals[i]!;
        demand(
          !(current.startsAt < other.endsAt && other.startsAt < current.endsAt),
        );
      }
    return { version: parsed.version, intervals: data.intervals };
  } catch {
    throw new GymStorageError("INVALID_RECORD");
  }
}
/** CAS every read bucket including empty tombstones: interval checks cannot race a second insert. */
export async function intervalWrites(
  db: LocalGymDatabase,
  oldKeys: Row[],
  newKeys: Row[],
  previous: Interval | undefined,
  next: Interval | undefined,
): Promise<TransactWriteItem[]> {
  const keys = new Map([...oldKeys, ...newKeys].map((k) => [rowId(k), k]));
  const newSet = new Set(newKeys.map(rowId));
  const writes: TransactWriteItem[] = [];
  for (const [ref, at] of keys) {
    const item = (
      await sendGym(
        db,
        new GetItemCommand({
          TableName: GYM_TABLE,
          Key: at,
          ConsistentRead: true,
        }),
      )
    ).Item;
    const old = readBucket(item, at);
    if (oldKeys.some((k) => rowId(k) === ref) && previous)
      demand(
        old.intervals.some((i) => stable(i) === stable(previous)),
        "INVALID_STATE",
      );
    if (!oldKeys.some((k) => rowId(k) === ref) && next)
      demand(!old.intervals.some((i) => i.id === next.id), "DUPLICATE");
    const intervals = old.intervals.filter(
      (i) => i.id !== (previous?.id ?? next?.id),
    );
    if (next && newSet.has(ref)) {
      demand(
        !intervals.some(
          (i) => i.startsAt < next.endsAt && next.startsAt < i.endsAt,
        ),
        "TIME_CONFLICT",
      );
      intervals.push(next);
    }
    if (intervals.length > MAX_INTERVALS) throw new GymStorageError("LIMIT");
    intervals.sort(
      (a, b) =>
        a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id),
    );
    writes.push(
      put(record(at, "gym-intervals-v1", { intervals }, old.version + 1), item),
    );
  }
  return writes;
}
