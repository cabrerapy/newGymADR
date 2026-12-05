import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { id, demand, whole } from "../../domain/gym/validation.js";
import { validateStudent } from "../../domain/gym/students.js";
import {
  validateSchedule,
  validateOccurrence,
} from "../../domain/gym/classes.js";
import { validateAssignment } from "../../domain/gym/assignments.js";
import type {
  Student,
  ClassSchedule,
  ClassOccurrence,
  CoachAssignment,
  DomainPolicy,
} from "../../domain/gym/models.js";
import { GYM_TABLE, GymStorageError, type Row } from "./database.js";
export interface Entities {
  student: Student;
  schedule: ClassSchedule;
  occurrence: ClassOccurrence;
  assignment: CoachAssignment;
}
export type Kind = keyof Entities;
const prefix: Record<Kind, string> = {
  student: "STUDENT",
  schedule: "SCHEDULE",
  occurrence: "OCCURRENCE",
  assignment: "ASSIGNMENT",
};
export function key(gym: string, sk: string, partition?: string): Row {
  id(gym);
  return { PK: { S: partition ?? `GYM#${gym}` }, SK: { S: sk } };
}
export function entityKey(kind: Kind, gym: string, ref: string) {
  id(ref);
  return key(gym, `${prefix[kind]}#${ref}`);
}
export function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .filter((k) => v[k] !== undefined)
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
export function validate<K extends Kind>(
  kind: K,
  value: Entities[K],
  p: DomainPolicy,
) {
  if (kind === "student") validateStudent(value as Student);
  else if (kind === "schedule") validateSchedule(value as ClassSchedule, p);
  else if (kind === "occurrence")
    validateOccurrence(value as ClassOccurrence, p);
  else validateAssignment(value as CoachAssignment);
}
export function record(
  at: Row,
  type: string,
  data: unknown,
  version: number,
): Row {
  whole(version, 1);
  const payload = stable(data);
  if (payload.length > 65536) throw new GymStorageError("LIMIT");
  return {
    ...at,
    entity: { S: type },
    schemaVersion: { N: "1" },
    version: { N: String(version) },
    payload: { S: payload },
  };
}
export function parse(
  item: Row | undefined,
  at: Row,
  type: string,
): { data: unknown; version: number } {
  try {
    demand(
      item &&
        Object.keys(item).length === 6 &&
        stable(item.PK) === stable(at.PK) &&
        stable(item.SK) === stable(at.SK) &&
        stable(item.entity) === stable({ S: type }) &&
        stable(item.schemaVersion) === stable({ N: "1" }) &&
        Object.keys(item.version ?? {}).length === 1 &&
        typeof item.version?.N === "string" &&
        /^[1-9][0-9]*$/.test(item.version.N) &&
        Object.keys(item.payload ?? {}).length === 1 &&
        typeof item.payload?.S === "string" &&
        item.payload.S.length <= 65536,
    );
    const version = Number(item.version.N);
    whole(version, 1);
    const data = JSON.parse(item.payload.S);
    demand(stable(data) === item.payload.S);
    return { data, version };
  } catch {
    throw new GymStorageError("INVALID_RECORD");
  }
}
export function encode<K extends Kind>(
  kind: K,
  value: Entities[K],
  p: DomainPolicy,
  at = entityKey(kind, value.gymId, value.id),
): Row {
  validate(kind, value, p);
  return record(at, `gym-${kind}-v1`, value, value.version);
}
export function decode<K extends Kind>(
  kind: K,
  gym: string,
  ref: string,
  item: Row | undefined,
  p: DomainPolicy,
  at = entityKey(kind, gym, ref),
): Entities[K] {
  try {
    const { data, version } = parse(item, at, `gym-${kind}-v1`);
    const value = data as Entities[K];
    validate(kind, value, p);
    demand(
      value.id === ref && value.gymId === gym && value.version === version,
    );
    return value;
  } catch {
    throw new GymStorageError("INVALID_RECORD");
  }
}
export function check(table: string, row: Row): TransactWriteItem {
  const names: Record<string, string> = {},
    values: Row = {};
  const expression = Object.keys(row)
    .filter((k) => k !== "PK" && k !== "SK")
    .sort()
    .map((k, i) => {
      names[`#f${i}`] = k;
      values[`:f${i}`] = row[k]!;
      return `#f${i} = :f${i}`;
    })
    .join(" AND ");
  return {
    ConditionCheck: {
      TableName: table,
      Key: { PK: row.PK!, SK: row.SK! },
      ConditionExpression: expression,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    },
  };
}
export function put(next: Row, previous?: Row): TransactWriteItem {
  if (!previous)
    return {
      Put: {
        TableName: GYM_TABLE,
        Item: next,
        ConditionExpression: "attribute_not_exists(PK)",
      },
    };
  const { Key, ...condition } = check(GYM_TABLE, previous).ConditionCheck!;
  return { Put: { ...condition, Item: next } };
}
export function remove(previous: Row): TransactWriteItem {
  return { Delete: check(GYM_TABLE, previous).ConditionCheck! };
}
export function rowId(row: Row) {
  return `${row.PK!.S}:${row.SK!.S}`;
}
export function occurrenceRows(o: ClassOccurrence, p: DomainPolicy) {
  const sk = `CLASS#${o.startsAt}#${o.id}`;
  return [
    encode("occurrence", o, p),
    encode(
      "occurrence",
      o,
      p,
      key(o.gymId, sk, `GYM#${o.gymId}#DATE#${o.localDate}`),
    ),
    encode(
      "occurrence",
      o,
      p,
      key(
        o.gymId,
        sk,
        `GYM#${o.gymId}#COACH#${o.coachUserId}#DATE#${o.localDate}`,
      ),
    ),
  ];
}
export function assignmentRows(a: CoachAssignment, p: DomainPolicy) {
  return [
    encode("assignment", a, p),
    encode(
      "assignment",
      a,
      p,
      key(
        a.gymId,
        `COACH#${a.coachUserId}#${a.id}`,
        `GYM#${a.gymId}#ASSIGN#${a.targetKind}#${a.targetId}`,
      ),
    ),
    encode(
      "assignment",
      a,
      p,
      key(
        a.gymId,
        `ASSIGNMENT#${a.id}`,
        `GYM#${a.gymId}#COACH#${a.coachUserId}#ASSIGN`,
      ),
    ),
  ];
}
export function changes(
  next: Row[],
  previous: Row[] = [],
): TransactWriteItem[] {
  const old = new Map(previous.map((r) => [rowId(r), r])),
    fresh = new Map(next.map((r) => [rowId(r), r]));
  return [
    ...next.map((r) => put(r, old.get(rowId(r)))),
    ...previous.filter((r) => !fresh.has(rowId(r))).map(remove),
  ];
}
export function cursor(
  pk: string,
  prefixValue: string,
  scope: string,
  token?: string,
): Row | undefined {
  if (token === undefined) return undefined;
  try {
    demand(typeof token === "string" && token.length < 4096);
    const raw = Buffer.from(token, "base64url");
    demand(raw.toString("base64url") === token);
    const data = JSON.parse(raw.toString("utf8"));
    demand(
      Object.keys(data).length === 4 &&
        data.v === 1 &&
        data.pk === pk &&
        data.scope === scope &&
        typeof data.sk === "string" &&
        data.sk.startsWith(prefixValue) &&
        data.sk.length < 1024,
    );
    return { PK: { S: pk }, SK: { S: data.sk } };
  } catch {
    throw new GymStorageError("INVALID_CURSOR");
  }
}
export function nextCursor(
  last: Row | undefined,
  scope: string,
): string | undefined {
  return last
    ? Buffer.from(
        JSON.stringify({ v: 1, pk: last.PK!.S, sk: last.SK!.S, scope }),
      ).toString("base64url")
    : undefined;
}
