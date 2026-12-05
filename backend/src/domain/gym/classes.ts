import { createHash } from 'node:crypto';
import { demand, id, whole, exact, label } from './validation.js';
import {
  BUSINESS_TIME_ZONE,
  utc,
  localDate,
  localTime,
  localToUtc,
  addMinutes,
  addDays,
  weekday,
  businessDate,
  businessTime,
  metadata,
} from './time.js';
import { requireAdmin } from './access.js';
import { assignmentCovers, validateAssignment } from './assignments.js';
import { validatePolicy, validateCapacity } from './capacity.js';
import type {
  ClassSchedule,
  ClassOccurrence,
  ScheduleDraft,
  OccurrenceDraft,
  OccurrenceChanges,
  ScheduleStatus,
  CoachAssignment,
  DomainActor,
  DomainPolicy,
} from './models.js';
const scheduleFields = [
  'id',
  'gymId',
  'title',
  'weekday',
  'startTime',
  'durationMinutes',
  'capacity',
  'coachUserId',
  'validFrom',
  'timeZone',
];
function scheduleShape(s: ScheduleDraft, p: DomainPolicy) {
  validatePolicy(p);
  for (const ref of [s.id, s.gymId, s.coachUserId]) id(ref);
  label(s.title, 120);
  whole(s.weekday, 1, 7);
  localTime(s.startTime);
  whole(s.durationMinutes, 1, p.maxDurationMinutes);
  validateCapacity(s.capacity, 0, p);
  localDate(s.validFrom);
  if (s.validUntil !== undefined) {
    localDate(s.validUntil);
    demand(s.validUntil >= s.validFrom, 'INVALID_DATE');
  }
  demand(s.timeZone === BUSINESS_TIME_ZONE);
}
export function validateSchedule(s: ClassSchedule, p: DomainPolicy) {
  exact(s, [...scheduleFields, 'status', 'createdAt', 'updatedAt', 'version'], ['validUntil']);
  scheduleShape(s, p);
  metadata(s.createdAt, s.updatedAt, s.version);
  demand(['draft', 'active', 'paused', 'archived'].includes(s.status));
}
export function createSchedule(
  value: ScheduleDraft,
  actor: DomainActor,
  p: DomainPolicy,
  now: string,
): ClassSchedule {
  exact(value, scheduleFields, ['validUntil']);
  scheduleShape(value, p);
  utc(now);
  requireAdmin(actor, value.gymId, 'schedules:manage');
  return Object.freeze({
    ...value,
    title: label(value.title, 120),
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    version: 1,
  });
}
function assignmentLink(s: ClassSchedule, a: CoachAssignment | undefined) {
  demand(a, 'UNASSIGNED');
  validateAssignment(a);
  demand(
    a.status === 'active' &&
      a.gymId === s.gymId &&
      a.coachUserId === s.coachUserId &&
      a.targetKind === 'schedule' &&
      a.targetId === s.id,
    'UNASSIGNED',
  );
}
const scheduleTransitions: Record<ScheduleStatus, readonly ScheduleStatus[]> = {
  draft: ['active', 'archived'],
  active: ['paused', 'archived'],
  paused: ['active', 'archived'],
  archived: [],
};
export function changeScheduleStatus(
  s: ClassSchedule,
  next: ScheduleStatus,
  expectedVersion: number,
  actor: DomainActor,
  p: DomainPolicy,
  now: string,
  a?: CoachAssignment,
): ClassSchedule {
  validateSchedule(s, p);
  utc(now);
  requireAdmin(actor, s.gymId, 'schedules:manage');
  demand(s.version === expectedVersion, 'VERSION_CONFLICT');
  demand(now >= s.updatedAt, 'INVALID_DATE');
  demand(scheduleTransitions[s.status].includes(next), 'INVALID_STATE');
  if (next === 'active') assignmentLink(s, a);
  const result = { ...s, status: next, version: s.version + 1, updatedAt: now };
  validateSchedule(result, p);
  return Object.freeze(result);
}
export function reviseSchedule(
  s: ClassSchedule,
  changes: Partial<Omit<ScheduleDraft, 'id' | 'gymId'>>,
  expectedVersion: number,
  actor: DomainActor,
  p: DomainPolicy,
  now: string,
  a?: CoachAssignment,
): ClassSchedule {
  validateSchedule(s, p);
  exact(
    changes,
    [],
    scheduleFields.filter((k) => !['id', 'gymId'].includes(k)).concat('validUntil'),
  );
  demand(Object.keys(changes).length > 0);
  requireAdmin(actor, s.gymId, 'schedules:manage');
  utc(now);
  demand(s.version === expectedVersion, 'VERSION_CONFLICT');
  demand(s.status !== 'archived', 'INVALID_STATE');
  demand(now >= s.updatedAt, 'INVALID_DATE');
  const result = {
    ...s,
    ...changes,
    title: label(changes.title ?? s.title, 120),
    version: s.version + 1,
    updatedAt: now,
  };
  validateSchedule(result, p);
  if (result.status === 'active') assignmentLink(result, a);
  return Object.freeze(result);
}
export function validateOccurrence(o: ClassOccurrence, p: DomainPolicy) {
  exact(
    o,
    [
      'id',
      'gymId',
      'title',
      'localDate',
      'startsAt',
      'endsAt',
      'capacity',
      'allocatedCount',
      'coachUserId',
      'status',
      'timeZone',
      'version',
      'createdAt',
      'updatedAt',
    ],
    ['scheduleId', 'scheduleVersion'],
  );
  for (const ref of [o.id, o.gymId, o.coachUserId]) id(ref);
  label(o.title, 120);
  localDate(o.localDate);
  utc(o.startsAt);
  utc(o.endsAt);
  demand(o.endsAt > o.startsAt && businessDate(o.startsAt) === o.localDate, 'INVALID_DATE');
  whole((Date.parse(o.endsAt) - Date.parse(o.startsAt)) / 60000, 1, p.maxDurationMinutes);
  demand(o.timeZone === BUSINESS_TIME_ZONE);
  validateCapacity(o.capacity, o.allocatedCount, p);
  metadata(o.createdAt, o.updatedAt, o.version);
  demand(['scheduled', 'cancelled', 'completed'].includes(o.status));
  demand(Object.hasOwn(o, 'scheduleId') === Object.hasOwn(o, 'scheduleVersion'));
  if (o.scheduleId !== undefined) {
    id(o.scheduleId);
    whole(o.scheduleVersion, 1);
  }
}
function requireAssigned(o: ClassOccurrence, a: CoachAssignment) {
  validateAssignment(a);
  const target = a.targetKind === 'schedule' ? o.scheduleId : o.id;
  demand(
    target &&
      assignmentCovers(a, {
        gymId: o.gymId,
        coachUserId: o.coachUserId,
        targetKind: a.targetKind,
        targetId: target,
        startsAt: o.startsAt,
        endsAt: o.endsAt,
      }),
    'UNASSIGNED',
  );
}
export function findOccurrenceConflicts(
  proposed: ClassOccurrence,
  others: readonly ClassOccurrence[],
  p: DomainPolicy,
): readonly string[] {
  validateOccurrence(proposed, p);
  demand(Array.isArray(others));
  if (proposed.status !== 'scheduled') return [];
  return others
    .filter((o) => {
      validateOccurrence(o, p);
      return (
        o.id !== proposed.id &&
        o.gymId === proposed.gymId &&
        o.status === 'scheduled' &&
        (p.conflictScope === 'gym' || o.coachUserId === proposed.coachUserId) &&
        proposed.startsAt < o.endsAt &&
        o.startsAt < proposed.endsAt
      );
    })
    .map((o) => o.id);
}
function finish(
  o: ClassOccurrence,
  a: CoachAssignment,
  p: DomainPolicy,
  now: string,
  others: readonly ClassOccurrence[],
) {
  utc(now);
  validateOccurrence(o, p);
  demand(o.startsAt >= now, 'PAST_OCCURRENCE');
  requireAssigned(o, a);
  demand(findOccurrenceConflicts(o, others, p).length === 0, 'TIME_CONFLICT');
  return Object.freeze(o);
}
export function createOccurrence(
  value: OccurrenceDraft,
  actor: DomainActor,
  a: CoachAssignment,
  p: DomainPolicy,
  now: string,
  others: readonly ClassOccurrence[],
): ClassOccurrence {
  exact(value, [
    'id',
    'gymId',
    'title',
    'localDate',
    'startTime',
    'durationMinutes',
    'capacity',
    'coachUserId',
  ]);
  requireAdmin(actor, value.gymId, 'classes:manage');
  validatePolicy(p);
  whole(value.durationMinutes, 1, p.maxDurationMinutes);
  demand(!others.some((o) => o.id === value.id && o.gymId === value.gymId), 'DUPLICATE');
  const startsAt = localToUtc(value.localDate, value.startTime);
  return finish(
    {
      id: value.id,
      gymId: value.gymId,
      title: label(value.title, 120),
      localDate: value.localDate,
      startsAt,
      endsAt: addMinutes(startsAt, value.durationMinutes),
      capacity: value.capacity,
      allocatedCount: 0,
      coachUserId: value.coachUserId,
      status: 'scheduled',
      timeZone: BUSINESS_TIME_ZONE,
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
    a,
    p,
    now,
    others,
  );
}
export function generateOccurrence(
  s: ClassSchedule,
  date: string,
  a: CoachAssignment,
  p: DomainPolicy,
  now: string,
  others: readonly ClassOccurrence[],
): ClassOccurrence {
  validateSchedule(s, p);
  localDate(date);
  demand(s.status === 'active', 'INVALID_STATE');
  demand(
    date >= s.validFrom &&
      (s.validUntil === undefined || date <= s.validUntil) &&
      weekday(date) === s.weekday,
    'INVALID_DATE',
  );
  const startsAt = localToUtc(date, s.startTime);
  const idValue =
    'occ_' +
    createHash('sha256')
      .update(JSON.stringify([s.gymId, s.id, date]))
      .digest('hex');
  demand(!others.some((o) => o.id === idValue && o.gymId === s.gymId), 'DUPLICATE');
  return finish(
    {
      id: idValue,
      gymId: s.gymId,
      title: s.title,
      localDate: date,
      startsAt,
      endsAt: addMinutes(startsAt, s.durationMinutes),
      capacity: s.capacity,
      allocatedCount: 0,
      coachUserId: s.coachUserId,
      status: 'scheduled',
      timeZone: BUSINESS_TIME_ZONE,
      scheduleId: s.id,
      scheduleVersion: s.version,
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
    a,
    p,
    now,
    others,
  );
}
export function generateOccurrences(
  s: ClassSchedule,
  from: string,
  to: string,
  a: CoachAssignment,
  p: DomainPolicy,
  now: string,
  others: readonly ClassOccurrence[],
): readonly ClassOccurrence[] {
  validateSchedule(s, p);
  demand(s.status === 'active', 'INVALID_STATE');
  localDate(from);
  localDate(to);
  demand(from <= to, 'INVALID_DATE');
  const days = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000;
  whole(days, 0, p.maxGenerationDays - 1);
  const result: ClassOccurrence[] = [];
  for (let i = 0; i <= days; i++) {
    const date = addDays(from, i);
    if (
      date >= s.validFrom &&
      (s.validUntil === undefined || date <= s.validUntil) &&
      weekday(date) === s.weekday
    )
      result.push(generateOccurrence(s, date, a, p, now, [...others, ...result]));
  }
  return Object.freeze(result);
}
export function reviseOccurrence(
  o: ClassOccurrence,
  changes: OccurrenceChanges,
  expectedVersion: number,
  actor: DomainActor,
  a: CoachAssignment,
  p: DomainPolicy,
  now: string,
  others: readonly ClassOccurrence[],
): ClassOccurrence {
  validateOccurrence(o, p);
  exact(changes, [], ['localDate', 'startTime', 'durationMinutes', 'capacity', 'coachUserId']);
  demand(Object.keys(changes).length > 0);
  requireAdmin(actor, o.gymId, 'classes:manage');
  utc(now);
  demand(o.version === expectedVersion, 'VERSION_CONFLICT');
  demand(o.status === 'scheduled', 'INVALID_STATE');
  demand(now < o.startsAt && now >= o.updatedAt, 'PAST_OCCURRENCE');
  const date = changes.localDate ?? o.localDate;
  const startsAt = localToUtc(date, changes.startTime ?? businessTime(o.startsAt));
  const duration =
    changes.durationMinutes ?? (Date.parse(o.endsAt) - Date.parse(o.startsAt)) / 60000;
  whole(duration, 1, p.maxDurationMinutes);
  return finish(
    {
      ...o,
      localDate: date,
      startsAt,
      endsAt: addMinutes(startsAt, duration),
      capacity: changes.capacity ?? o.capacity,
      coachUserId: changes.coachUserId ?? o.coachUserId,
      version: o.version + 1,
      updatedAt: now,
    },
    a,
    p,
    now,
    others,
  );
}
export function transitionOccurrence(
  o: ClassOccurrence,
  next: 'cancelled' | 'completed',
  expectedVersion: number,
  actor: DomainActor,
  p: DomainPolicy,
  now: string,
): ClassOccurrence {
  validateOccurrence(o, p);
  requireAdmin(actor, o.gymId, 'classes:manage');
  utc(now);
  demand(o.version === expectedVersion, 'VERSION_CONFLICT');
  demand(o.status === 'scheduled' && ['cancelled', 'completed'].includes(next), 'INVALID_STATE');
  demand(now >= o.updatedAt, 'INVALID_DATE');
  demand(next === 'completed' ? now >= o.endsAt : now < o.startsAt, 'PAST_OCCURRENCE');
  const result = { ...o, status: next, version: o.version + 1, updatedAt: now };
  validateOccurrence(result, p);
  return Object.freeze(result);
}
export function requireOccurrence(value: ClassOccurrence | null): ClassOccurrence {
  demand(value, 'NOT_FOUND');
  return value;
}
