import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerStudent, changeStudentStatus } from '../src/domain/gym/students.js';
import {
  assignCoach,
  assignmentCovers,
  revokeAssignment,
  canCoachReadOccurrence,
} from '../src/domain/gym/assignments.js';
import {
  createSchedule,
  changeScheduleStatus,
  reviseSchedule,
  generateOccurrence,
  generateOccurrences,
  createOccurrence,
  reviseOccurrence,
  transitionOccurrence,
  findOccurrenceConflicts,
  requireOccurrence,
} from '../src/domain/gym/classes.js';
import { validateCapacity, canAllocate } from '../src/domain/gym/capacity.js';
import {
  localDate,
  localTime,
  localToUtc,
  businessDate,
  businessTime,
  utc,
  addDays,
  weekday,
} from '../src/domain/gym/time.js';
import {
  actor,
  admin,
  coach,
  gym,
  now,
  policy,
  scheduleDraft,
  assignmentDraft,
  occurrenceDraft,
  fixture,
} from './gym-domain-fixtures.js';
const studentInput = {
  id: 'synthetic-student-profile',
  gymId: gym,
  givenName: ' Persona ',
  familyName: 'Sintética',
  contact: { email: 'student@example.invalid', phone: '+99912345678' },
};
const noDuplicates = { byId: null, byUser: null };
const student = () => registerStudent(studentInput, admin, now, noDuplicates);

test('004A student: valid minimal registration normalizes names and copies contact', () => {
  const s = student();
  assert.equal(s.givenName, 'Persona');
  assert.equal(s.status, 'active');
  assert.equal(s.joinedAt, now);
  assert.equal(s.version, 1);
  assert.notEqual(s.contact, studentInput.contact);
  assert.ok(Object.isFrozen(s.contact));
});
test('004A student: invalid names, contacts, IDs, extra PII and dates reject', () => {
  for (const patch of [
    { givenName: ' ' },
    { familyName: 'x\nsecret' },
    { id: 'bad#id' },
    { contact: { email: 'bad' } },
    { contact: { email: 'synthetic\u0000@example.invalid' } },
    { contact: { phone: '123' } },
    { contact: {} },
    { birthDate: '2000-01-01' },
  ])
    assert.throws(() =>
      registerStudent(
        { ...studentInput, ...patch } as typeof studentInput,
        admin,
        now,
        noDuplicates,
      ),
    );
  assert.throws(() =>
    registerStudent(studentInput, admin, '2026-02-30T00:00:00.000Z', noDuplicates),
  );
});
test('004A student: duplicate ID rejected, identical names alone are not duplicates', () => {
  const existing = student();
  assert.throws(() => registerStudent(studentInput, admin, now, { byId: existing, byUser: null }), {
    code: 'DUPLICATE',
  });
  assert.notEqual(
    registerStudent({ ...studentInput, id: 'synthetic-other' }, admin, now, noDuplicates).id,
    existing.id,
  );
});
test('004A student: optional auth link requires trusted active STUDENT in same gym and unique link', () => {
  const linked = actor('STUDENT');
  const input = { ...studentInput, applicationUserId: linked.user!.id };
  assert.throws(() => registerStudent(input, admin, now, noDuplicates), { code: 'FORBIDDEN' });
  const s = registerStudent(input, admin, now, noDuplicates, linked.user);
  assert.equal(s.applicationUserId, linked.user!.id);
  assert.throws(
    () =>
      registerStudent(
        { ...input, id: 'synthetic-second' },
        admin,
        now,
        { byId: null, byUser: s },
        linked.user,
      ),
    { code: 'DUPLICATE' },
  );
  assert.throws(() =>
    registerStudent(input, admin, now, noDuplicates, {
      ...linked.user!,
      gymId: 'synthetic-other-gym',
    }),
  );
});
test('004A student: valid state transition increments version without mutating prior', () => {
  const s = student();
  const next = changeStudentStatus(s, 'suspended', 1, admin, now);
  assert.equal(next.version, 2);
  assert.equal(next.status, 'suspended');
  assert.equal(s.status, 'active');
  assert.equal(changeStudentStatus(next, 'active', 2, admin, now).status, 'active');
});
test('004A student: archived terminal, no-op and stale versions reject', () => {
  const s = student();
  assert.throws(() => changeStudentStatus(s, 'active', 1, admin, now), { code: 'INVALID_STATE' });
  assert.throws(() => changeStudentStatus(s, 'inactive', 2, admin, now), {
    code: 'VERSION_CONFLICT',
  });
  const archived = changeStudentStatus(s, 'archived', 1, admin, now);
  assert.throws(() => changeStudentStatus(archived, 'active', 2, admin, now));
});
for (const role of ['COACH', 'STUDENT', 'COMMUNITY_MANAGER'] as const)
  test(`004A authorization: ${role} cannot create students or manage schedules`, () => {
    assert.throws(() => registerStudent(studentInput, actor(role), now, noDuplicates), {
      code: 'FORBIDDEN',
    });
    assert.throws(() => createSchedule(scheduleDraft, actor(role), policy, now), {
      code: 'FORBIDDEN',
    });
  });
test('004A authorization: forged frontend grant cannot give STUDENT administrative capability', () => {
  const a = actor('STUDENT');
  const forged = {
    ...a,
    identity: {
      ...a.identity!,
      capabilities: [{ name: 'students:create' as const, scope: 'gym' as const }],
    },
  };
  assert.throws(() => registerStudent(studentInput, forged, now, noDuplicates), {
    code: 'FORBIDDEN',
  });
});
test('004A tenant: ADMIN of different gym and mismatched duplicate snapshot reject', () => {
  assert.throws(
    () =>
      registerStudent({ ...studentInput, gymId: 'synthetic-other-gym' }, admin, now, noDuplicates),
    { code: 'FORBIDDEN' },
  );
  assert.throws(
    () =>
      registerStudent(studentInput, admin, now, {
        byId: { ...student(), gymId: 'synthetic-other-gym' },
        byUser: null,
      }),
    { code: 'GYM_MISMATCH' },
  );
});
test('004A schedule: starts draft, activation requires valid target/coach assignment', () => {
  const f = fixture();
  assert.equal(f.draft.status, 'draft');
  assert.equal(f.schedule.status, 'active');
  assert.throws(() => changeScheduleStatus(f.draft, 'active', 1, admin, policy, now), {
    code: 'UNASSIGNED',
  });
  assert.throws(() =>
    changeScheduleStatus(f.draft, 'active', 1, admin, policy, now, {
      ...f.assignment,
      targetId: 'synthetic-other',
    }),
  );
});
test('004A schedule: weekday, time, duration, validity and timezone validation', () => {
  for (const patch of [
    { weekday: 0 },
    { weekday: 8 },
    { startTime: '24:00' },
    { durationMinutes: 0 },
    { durationMinutes: 181 },
    { validFrom: '2026-02-30' },
    { validUntil: '2025-12-31' },
    { timeZone: 'UTC' },
  ])
    assert.throws(() =>
      createSchedule({ ...scheduleDraft, ...patch } as typeof scheduleDraft, admin, policy, now),
    );
});
test('004A capacity: zero, negative, fractional and above configured maximum reject', () => {
  for (const cap of [0, -1, 1.5, 31, NaN]) assert.throws(() => validateCapacity(cap, 0, policy));
  assert.throws(() => validateCapacity(10, -1, policy));
  assert.throws(() => validateCapacity(10, 11, policy), { code: 'CAPACITY' });
});
test('004A occurrence: valid snapshot has independent stable ID, source revision and UTC bounds', () => {
  const f = fixture();
  assert.equal(f.occurrence.localDate, '2026-01-05');
  assert.equal(f.occurrence.startsAt, '2026-01-05T11:00:00.000Z');
  assert.equal(f.occurrence.endsAt, '2026-01-05T12:00:00.000Z');
  assert.equal(f.occurrence.scheduleVersion, f.schedule.version);
  assert.equal(f.occurrence.allocatedCount, 0);
  assert.notEqual(f.occurrence.id, f.schedule.id);
});
test('004A occurrence: cancelled class is terminal and never eligible for allocation', () => {
  const f = fixture();
  const cancelled = transitionOccurrence(f.occurrence, 'cancelled', 1, admin, policy, now);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(canAllocate(cancelled, 1, policy, now), false);
  assert.throws(
    () => reviseOccurrence(cancelled, { capacity: 15 }, 2, admin, f.assignment, policy, now, []),
    { code: 'INVALID_STATE' },
  );
  assert.throws(() => transitionOccurrence(cancelled, 'completed', 2, admin, policy, now));
});
test('004A occurrence: teacher change needs a covering assignment and preserves previous snapshot', () => {
  const f = fixture(),
    newCoach = actor('COACH', gym, 'synthetic-coach-second');
  const a = assignCoach(
    assignmentDraft('occurrence', f.occurrence.id, newCoach.user!.id),
    newCoach.user!,
    { id: f.occurrence.id, gymId: gym, kind: 'occurrence' },
    admin,
    now,
  );
  const updated = reviseOccurrence(
    f.occurrence,
    { coachUserId: newCoach.user!.id },
    1,
    admin,
    a,
    policy,
    now,
    [],
  );
  assert.equal(updated.coachUserId, newCoach.user!.id);
  assert.equal(f.occurrence.coachUserId, coach.user!.id);
  assert.throws(
    () =>
      reviseOccurrence(
        f.occurrence,
        { coachUserId: newCoach.user!.id },
        1,
        admin,
        f.assignment,
        policy,
        now,
        [],
      ),
    { code: 'UNASSIGNED' },
  );
});
test('004A coach: reads only assigned occurrence with existing assigned capability', () => {
  const f = fixture();
  assert.equal(canCoachReadOccurrence(coach, f.occurrence, f.assignment), true);
  assert.equal(
    canCoachReadOccurrence(actor('COACH', gym, 'synthetic-unassigned'), f.occurrence, f.assignment),
    false,
  );
  assert.equal(
    canCoachReadOccurrence(
      actor('COACH', 'synthetic-other-gym', coach.user!.id),
      f.occurrence,
      f.assignment,
    ),
    false,
  );
  assert.equal(canCoachReadOccurrence(actor('STUDENT'), f.occurrence, f.assignment), false);
  assert.throws(
    () => reviseOccurrence(f.occurrence, { capacity: 12 }, 1, coach, f.assignment, policy, now, []),
    { code: 'FORBIDDEN' },
  );
});
test('004A assignment: requires active COACH, matching tenant and target', () => {
  assert.throws(() =>
    assignCoach(
      assignmentDraft(),
      actor('STUDENT').user!,
      { id: scheduleDraft.id, gymId: gym, kind: 'schedule' },
      admin,
      now,
    ),
  );
  assert.throws(() =>
    assignCoach(
      assignmentDraft(),
      { ...coach.user!, status: 'suspended' },
      { id: scheduleDraft.id, gymId: gym, kind: 'schedule' },
      admin,
      now,
    ),
  );
  assert.throws(
    () =>
      assignCoach(
        assignmentDraft(),
        coach.user!,
        { id: scheduleDraft.id, gymId: 'synthetic-other-gym', kind: 'schedule' },
        admin,
        now,
      ),
    { code: 'GYM_MISMATCH' },
  );
});
test('004A assignment: full class interval must fit validity, revoked assignments deny', () => {
  const f = fixture();
  const c = {
    gymId: gym,
    coachUserId: coach.user!.id,
    targetKind: 'schedule' as const,
    targetId: scheduleDraft.id,
    startsAt: f.occurrence.startsAt,
    endsAt: f.occurrence.endsAt,
  };
  assert.equal(assignmentCovers(f.assignment, c), true);
  assert.equal(
    assignmentCovers({ ...f.assignment, validUntil: '2026-01-05T11:30:00.000Z' }, c),
    false,
  );
  const revoked = revokeAssignment(f.assignment, 1, admin, now);
  assert.equal(assignmentCovers(revoked, c), false);
  assert.equal(canCoachReadOccurrence(coach, f.occurrence, revoked), false);
});
test('004A conflicts: overlap for same coach blocks, adjacent intervals do not', () => {
  const f = fixture();
  const overlap = {
    ...f.occurrence,
    id: 'synthetic-overlap',
    startsAt: '2026-01-05T11:30:00.000Z',
    endsAt: '2026-01-05T12:30:00.000Z',
  };
  assert.deepEqual(findOccurrenceConflicts(f.occurrence, [overlap], policy), [overlap.id]);
  const adjacent = {
    ...overlap,
    startsAt: f.occurrence.endsAt,
    endsAt: '2026-01-05T13:00:00.000Z',
  };
  assert.deepEqual(findOccurrenceConflicts(f.occurrence, [adjacent], policy), []);
  assert.throws(
    () => generateOccurrence(f.schedule, '2026-01-05', f.assignment, policy, now, [overlap]),
    { code: 'TIME_CONFLICT' },
  );
});
test('004A conflicts: tenant isolation, cancellation and explicitly configured parallelism', () => {
  const f = fixture();
  const other = { ...f.occurrence, id: 'synthetic-parallel', coachUserId: 'synthetic-other-coach' };
  assert.deepEqual(findOccurrenceConflicts(f.occurrence, [other], policy), []);
  assert.equal(
    findOccurrenceConflicts(f.occurrence, [other], { ...policy, conflictScope: 'gym' }).length,
    1,
  );
  assert.deepEqual(
    findOccurrenceConflicts(f.occurrence, [{ ...other, gymId: 'synthetic-other-gym' }], {
      ...policy,
      conflictScope: 'gym',
    }),
    [],
  );
  assert.deepEqual(
    findOccurrenceConflicts(f.occurrence, [{ ...other, status: 'cancelled' }], {
      ...policy,
      conflictScope: 'gym',
    }),
    [],
  );
});
test('004A calendar: rejects impossible dates and preserves leap/year boundaries', () => {
  for (const d of [
    '2026-02-29',
    '2024-02-30',
    '2026-13-01',
    '2026-00-01',
    '2026-01-00',
    '2026-4-01',
    '1899-12-31',
  ])
    assert.throws(() => localDate(d));
  localDate('2024-02-29');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(weekday('2026-01-05'), 1);
  for (const t of ['24:00', '08:60', '8:00', '09:00:00']) assert.throws(() => localTime(t));
});
test('004A timezone: Asuncion conversion roundtrips UTC without browser timezone', () => {
  assert.equal(localToUtc('2026-06-01', '09:00'), '2026-06-01T12:00:00.000Z');
  assert.equal(businessDate('2026-01-06T01:00:00.000Z'), '2026-01-05');
  assert.equal(businessTime('2026-01-05T11:00:00.000Z'), '08:00');
  assert.throws(() => utc('2026-01-05T08:00:00-03:00'));
});
test('004A timezone: historical nonexistent and ambiguous civil times reject explicitly', () => {
  assert.throws(() => localToUtc('2024-10-06', '00:30'), { code: 'NONEXISTENT_TIME' });
  assert.throws(() => localToUtc('2024-03-23', '23:30'), { code: 'AMBIGUOUS_TIME' });
});
test('004A historical snapshots: schedule revision never edits existing occurrences', () => {
  const f = fixture(),
    before = structuredClone(f.occurrence);
  const changed = reviseSchedule(
    f.schedule,
    { startTime: '09:00', capacity: 15 },
    2,
    admin,
    policy,
    now,
    f.assignment,
  );
  assert.deepEqual(f.occurrence, before);
  const next = generateOccurrence(changed, '2026-01-12', f.assignment, policy, now, []);
  assert.equal(next.capacity, 15);
  assert.equal(next.scheduleVersion, 3);
  assert.equal(f.occurrence.capacity, 10);
  assert.throws(
    () => generateOccurrence(changed, '2026-01-05', f.assignment, policy, now, [f.occurrence]),
    { code: 'DUPLICATE' },
  );
  assert.equal(
    generateOccurrence(changed, '2026-01-05', f.assignment, policy, now, []).id,
    f.occurrence.id,
  );
});
test('004A capacity: cannot shrink below allocated count; pure eligibility never mutates it', () => {
  const f = fixture(),
    busy = { ...f.occurrence, allocatedCount: 8 };
  assert.throws(
    () => reviseOccurrence(busy, { capacity: 7 }, 1, admin, f.assignment, policy, now, []),
    { code: 'CAPACITY' },
  );
  assert.equal(
    reviseOccurrence(busy, { capacity: 8 }, 1, admin, f.assignment, policy, now, []).capacity,
    8,
  );
  assert.equal(canAllocate(busy, 2, policy, now), true);
  assert.equal(canAllocate(busy, 3, policy, now), false);
  assert.equal(busy.allocatedCount, 8);
});
test('004A cancellation: count is retained for future reconciliation, not silently released', () => {
  const f = fixture(),
    busy = { ...f.occurrence, allocatedCount: 3 };
  assert.equal(transitionOccurrence(busy, 'cancelled', 1, admin, policy, now).allocatedCount, 3);
});
test('004A occurrence: not found, wrong day, out of validity, duplicate and past reject', () => {
  const f = fixture();
  assert.throws(() => requireOccurrence(null), { code: 'NOT_FOUND' });
  assert.throws(() => generateOccurrence(f.schedule, '2026-01-06', f.assignment, policy, now, []));
  assert.throws(() => generateOccurrence(f.schedule, '2027-01-04', f.assignment, policy, now, []));
  assert.throws(
    () =>
      generateOccurrence(
        f.schedule,
        '2026-01-05',
        f.assignment,
        policy,
        '2026-01-05T12:00:00.000Z',
        [],
      ),
    { code: 'PAST_OCCURRENCE' },
  );
  assert.throws(
    () => reviseOccurrence(f.occurrence, { capacity: 11 }, 2, admin, f.assignment, policy, now, []),
    { code: 'VERSION_CONFLICT' },
  );
});
test('004A manual occurrence: own assignment and reschedule produce valid independent snapshot', () => {
  const a = assignCoach(
    assignmentDraft('occurrence'),
    coach.user!,
    { id: occurrenceDraft.id, gymId: gym, kind: 'occurrence' },
    admin,
    now,
  );
  const o = createOccurrence(occurrenceDraft, admin, a, policy, now, []);
  assert.equal(o.scheduleId, undefined);
  const moved = reviseOccurrence(
    o,
    { localDate: '2026-01-06', startTime: '11:00', durationMinutes: 90 },
    1,
    admin,
    a,
    policy,
    now,
    [],
  );
  assert.equal(moved.startsAt, '2026-01-06T14:00:00.000Z');
  assert.equal(moved.endsAt, '2026-01-06T15:30:00.000Z');
  assert.equal(o.localDate, '2026-01-05');
  assert.throws(() => createOccurrence(occurrenceDraft, admin, a, policy, now, [o]), {
    code: 'DUPLICATE',
  });
});
test('004A generation: bounded inclusive date window, weekday and paused state', () => {
  const f = fixture();
  const generated = generateOccurrences(
    f.schedule,
    '2026-01-01',
    '2026-01-15',
    f.assignment,
    policy,
    now,
    [],
  );
  assert.deepEqual(
    generated.map((o) => o.localDate),
    ['2026-01-05', '2026-01-12'],
  );
  assert.throws(() =>
    generateOccurrences(f.schedule, '2026-01-01', '2026-03-01', f.assignment, policy, now, []),
  );
  const paused = changeScheduleStatus(f.schedule, 'paused', 2, admin, policy, now);
  assert.throws(() =>
    generateOccurrences(paused, '2026-01-01', '2026-01-01', f.assignment, policy, now, []),
  );
});
test('004A occurrence: completion requires end reached; past mutation is denied', () => {
  const f = fixture();
  assert.throws(() => transitionOccurrence(f.occurrence, 'completed', 1, admin, policy, now));
  assert.equal(
    transitionOccurrence(f.occurrence, 'completed', 1, admin, policy, f.occurrence.endsAt).status,
    'completed',
  );
  assert.throws(
    () =>
      reviseOccurrence(
        f.occurrence,
        { capacity: 20 },
        1,
        admin,
        f.assignment,
        policy,
        f.occurrence.startsAt,
        [],
      ),
    { code: 'PAST_OCCURRENCE' },
  );
});
test('004A calendar: overnight duration and cross-date conflicts use UTC intervals', () => {
  const a = assignCoach(
    assignmentDraft('occurrence'),
    coach.user!,
    { id: occurrenceDraft.id, gymId: gym, kind: 'occurrence' },
    admin,
    now,
  );
  const o = createOccurrence(
    { ...occurrenceDraft, startTime: '23:30', durationMinutes: 90 },
    admin,
    a,
    policy,
    now,
    [],
  );
  assert.equal(o.startsAt, '2026-01-06T02:30:00.000Z');
  assert.equal(o.endsAt, '2026-01-06T04:00:00.000Z');
  assert.equal(o.localDate, '2026-01-05');
  assert.equal(businessDate(o.endsAt), '2026-01-06');
  const nextDay = {
    ...o,
    id: 'synthetic-next-day',
    localDate: '2026-01-06',
    startsAt: '2026-01-06T03:30:00.000Z',
    endsAt: '2026-01-06T04:30:00.000Z',
  };
  assert.equal(findOccurrenceConflicts(o, [nextDay], policy).length, 1);
});
test('004A timezone: monthly and leap-day local roundtrips remain calendar-correct', () => {
  for (const date of [
    '2024-02-29',
    ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}-15`),
  ]) {
    const instant = localToUtc(date, '09:15');
    assert.equal(businessDate(instant), date);
    assert.equal(businessTime(instant), '09:15');
  }
});
