import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import {
  registerStudent,
  changeStudentStatus,
  reviseStudent,
} from "../../domain/gym/students.js";
import {
  createSchedule,
  changeScheduleStatus,
  reviseSchedule,
  generateOccurrence,
  createOccurrence,
  reviseOccurrence,
  transitionOccurrence,
  validateOccurrence,
} from "../../domain/gym/classes.js";
import {
  assignCoach,
  revokeAssignment,
  extendAssignment,
  assignmentCovers,
} from "../../domain/gym/assignments.js";
import { canAllocate } from "../../domain/gym/capacity.js";
import { demand, id, whole } from "../../domain/gym/validation.js";
import { utc, localDate, businessTime } from "../../domain/gym/time.js";
import type {
  Student,
  ClassSchedule,
  ClassOccurrence,
  CoachAssignment,
  Entity,
} from "../../domain/gym/models.js";
import type {
  StudentRepository,
  ClassScheduleRepository,
  ClassOccurrenceRepository,
  CoachAssignmentRepository,
  PageRequest,
  OccurrenceWriteCondition,
} from "../../domain/gym/repositories.js";
import { LocalGymDatabase, GYM_TABLE, GymStorageError } from "./database.js";
import type { GymPersistenceContext } from "./context.js";
import { GymStore } from "./store.js";
import {
  entityKey,
  key,
  encode,
  decode,
  parse,
  record,
  check,
  put,
  stable,
  changes,
  occurrenceRows,
  assignmentRows,
} from "./codec.js";
import {
  intervalWrites,
  coachDays,
  assignmentBucket,
  interval,
} from "./intervals.js";
function initial(e: Entity, now: string) {
  demand(
    e.version === 1 && e.createdAt === e.updatedAt && e.createdAt <= now,
    "INVALID_STATE",
  );
}
function update(old: Entity, next: Entity, expected: number, now: string) {
  demand(
    old.version === expected && next.version === expected + 1,
    "VERSION_CONFLICT",
  );
  demand(
    old.id === next.id &&
      old.gymId === next.gymId &&
      old.createdAt === next.createdAt &&
      next.updatedAt >= old.updatedAt &&
      next.updatedAt <= now,
    "INVALID_STATE",
  );
}
function equal(a: unknown, b: unknown) {
  demand(stable(a) === stable(b), "INVALID_STATE");
}
function userLink(gym: string, user: string) {
  id(user);
  return key(gym, `STUDENT_USER#${user}`);
}
function assignmentMatchesOccurrence(
  a: CoachAssignment,
  value: ClassSchedule | ClassOccurrence,
) {
  if (a.targetKind !== "occurrence") return;
  const o = value as ClassOccurrence;
  demand(
    assignmentCovers(a, {
      gymId: o.gymId,
      coachUserId: o.coachUserId,
      targetKind: "occurrence",
      targetId: o.id,
      startsAt: o.startsAt,
      endsAt: o.endsAt,
    }),
    "UNASSIGNED",
  );
}
export class LocalStudentRepository implements StudentRepository {
  constructor(private readonly s: GymStore) {}
  get(gym: string, id: string) {
    return this.s.get("student", gym, id, "students:read");
  }
  async getByApplicationUser(gym: string, user: string) {
    this.s.ctx.authorize(gym, "students:read");
    const at = userLink(gym, user),
      snap = await this.s.ctx.snapshot("students:read", [
        { table: GYM_TABLE, key: at },
      ]);
    const item = snap.items[0];
    if (!item) return null;
    const parsed = parse(item, at, "gym-user-link-v1");
    const data = parsed.data as { studentId: string };
    demand(data && Object.keys(data).length === 1);
    const value = await this.get(gym, data.studentId);
    if (!value || value.applicationUserId !== user)
      throw new GymStorageError("INVALID_RECORD");
    return value;
  }
  listByGym(gym: string, page: PageRequest, status?: Student["status"]) {
    if (status !== undefined)
      demand(["active", "inactive", "suspended", "archived"].includes(status));
    return this.s.page(
      "student",
      gym,
      `GYM#${gym}`,
      "STUDENT#",
      `students:${status ?? "all"}`,
      page,
      "students:read",
      (s) => status === undefined || s.status === status,
    );
  }
  async createUnique(value: Student) {
    const next = JSON.parse(stable(value)) as Student;
    const loaded = await this.s.load(
      "student",
      next.gymId,
      next.id,
      "students:create",
    );
    if (loaded.value) {
      if (stable(loaded.value) !== stable(next))
        throw new GymStorageError("CONFLICT");
      if (next.applicationUserId)
        demand(
          (await this.getByApplicationUser(next.gymId, next.applicationUserId))
            ?.id === next.id,
          "DUPLICATE",
        );
      return loaded.value;
    }
    initial(next, this.s.ctx.now());
    const linked = next.applicationUserId
      ? await this.s.ctx.user(next.applicationUserId)
      : null;
    const expected = registerStudent(
      {
        id: next.id,
        gymId: next.gymId,
        givenName: next.givenName,
        familyName: next.familyName,
        ...(next.contact ? { contact: next.contact } : {}),
        ...(next.applicationUserId
          ? { applicationUserId: next.applicationUserId }
          : {}),
      },
      this.s.ctx.actor,
      next.createdAt,
      { byId: null, byUser: null },
      linked,
    );
    equal(expected, next);
    const writes = [put(encode("student", next, this.s.ctx.policy))];
    if (next.applicationUserId)
      writes.push(
        put(
          record(
            userLink(next.gymId, next.applicationUserId),
            "gym-user-link-v1",
            { studentId: next.id },
            1,
          ),
        ),
      );
    await this.s.commit(writes, loaded.conditions);
    return next;
  }
  async replace(value: Student, expectedVersion: number) {
    const next = JSON.parse(stable(value)) as Student,
      old = await this.s.load(
        "student",
        next.gymId,
        next.id,
        "students:update",
      );
    demand(old.value, "NOT_FOUND");
    whole(expectedVersion, 1);
    demand(next.version === expectedVersion + 1, "VERSION_CONFLICT");
    if (
      old.value.version === next.version &&
      stable(old.value) === stable(next)
    )
      return old.value;
    update(old.value, next, expectedVersion, this.s.ctx.now());
    equal(
      old.value.status === next.status
        ? reviseStudent(
            old.value,
            {
              givenName: next.givenName,
              familyName: next.familyName,
              ...(next.contact ? { contact: next.contact } : {}),
            },
            expectedVersion,
            this.s.ctx.actor,
            next.updatedAt,
          )
        : changeStudentStatus(
            old.value,
            next.status,
            expectedVersion,
            this.s.ctx.actor,
            next.updatedAt,
          ),
      next,
    );
    await this.s.commit(
      [put(encode("student", next, this.s.ctx.policy), old.row)],
      old.conditions,
    );
    return next;
  }
}
export class LocalClassScheduleRepository implements ClassScheduleRepository {
  constructor(private readonly s: GymStore) {}
  get(gym: string, id: string) {
    return this.s.get("schedule", gym, id, "schedules:read");
  }
  listByGym(gym: string, page: PageRequest, day?: number) {
    if (day !== undefined) whole(day, 1, 7);
    return this.s.page(
      "schedule",
      gym,
      `GYM#${gym}`,
      "SCHEDULE#",
      `schedule:${day ?? "all"}`,
      page,
      "schedules:read",
      (v) => day === undefined || v.weekday === day,
    );
  }
  async createUnique(value: ClassSchedule) {
    const next = JSON.parse(stable(value)) as ClassSchedule,
      old = await this.s.load(
        "schedule",
        next.gymId,
        next.id,
        "schedules:manage",
      );
    if (old.value) {
      if (stable(old.value) !== stable(next))
        throw new GymStorageError("CONFLICT");
      return old.value;
    }
    initial(next, this.s.ctx.now());
    const { status, createdAt, updatedAt, version, ...draft } = next;
    equal(
      createSchedule(draft, this.s.ctx.actor, this.s.ctx.policy, createdAt),
      next,
    );
    await this.s.commit(
      [put(encode("schedule", next, this.s.ctx.policy))],
      old.conditions,
    );
    return next;
  }
  async replace(value: ClassSchedule, expectedVersion: number) {
    const next = JSON.parse(stable(value)) as ClassSchedule,
      old = await this.s.load(
        "schedule",
        next.gymId,
        next.id,
        "schedules:manage",
      );
    demand(old.value, "NOT_FOUND");
    whole(expectedVersion, 1);
    demand(next.version === expectedVersion + 1, "VERSION_CONFLICT");
    if (
      old.value.version === next.version &&
      stable(old.value) === stable(next)
    )
      return old.value;
    update(old.value, next, expectedVersion, this.s.ctx.now());
    const a =
      next.status === "active"
        ? await this.s.assignment("schedule", next.id, next.coachUserId)
        : undefined;
    if (old.value.status !== next.status)
      equal(
        changeScheduleStatus(
          old.value,
          next.status,
          expectedVersion,
          this.s.ctx.actor,
          this.s.ctx.policy,
          next.updatedAt,
          a?.value,
        ),
        next,
      );
    else {
      const { id, gymId, status, createdAt, updatedAt, version, ...draft } =
        next;
      equal(
        reviseSchedule(
          old.value,
          draft,
          expectedVersion,
          this.s.ctx.actor,
          this.s.ctx.policy,
          next.updatedAt,
          a?.value,
        ),
        next,
      );
    }
    await this.s.commit(
      [
        put(encode("schedule", next, this.s.ctx.policy), old.row),
        ...(a ? [a.condition] : []),
      ],
      old.conditions,
    );
    return next;
  }
}
export class LocalCoachAssignmentRepository implements CoachAssignmentRepository {
  constructor(private readonly s: GymStore) {}
  get(gym: string, id: string) {
    return this.s.get("assignment", gym, id, "coaches:read");
  }
  listByCoach(gym: string, coach: string, page: PageRequest) {
    id(coach);
    return this.s.page(
      "assignment",
      gym,
      `GYM#${gym}#COACH#${coach}#ASSIGN`,
      "ASSIGNMENT#",
      `coach-assignments:${coach}`,
      page,
      "coaches:read",
    );
  }
  listByTarget(
    gym: string,
    kind: CoachAssignment["targetKind"],
    ref: string,
    page: PageRequest,
  ) {
    demand(["schedule", "occurrence"].includes(kind));
    id(ref);
    return this.s.page(
      "assignment",
      gym,
      `GYM#${gym}#ASSIGN#${kind}#${ref}`,
      "COACH#",
      `target:${kind}:${ref}`,
      page,
      "coaches:read",
    );
  }
  listEffective(gym: string, coach: string, at: string, page: PageRequest) {
    id(coach);
    utc(at);
    return this.s.page(
      "assignment",
      gym,
      `GYM#${gym}#COACH#${coach}#ASSIGN`,
      "ASSIGNMENT#",
      `effective:${coach}:${at}`,
      page,
      "coaches:read",
      (v) =>
        v.status === "active" &&
        v.validFrom <= at &&
        (v.validUntil === undefined || v.validUntil > at),
    );
  }
  async planCreate(
    next: CoachAssignment,
    bundleTarget?: { id: string; gymId: string; kind: "occurrence" },
  ): Promise<TransactWriteItem[]> {
    initial(next, this.s.ctx.now());
    const target = bundleTarget
      ? { value: bundleTarget, row: undefined }
      : await (async () => {
          const row = await this.s.raw(
            entityKey(next.targetKind, next.gymId, next.targetId),
          );
          demand(row, "NOT_FOUND");
          const value = decode(
            next.targetKind,
            next.gymId,
            next.targetId,
            row,
            this.s.ctx.policy,
          );
          demand(
            next.targetKind === "schedule"
              ? (value as ClassSchedule).status !== "archived"
              : (value as ClassOccurrence).status === "scheduled",
            "INVALID_STATE",
          );
          assignmentMatchesOccurrence(next, value);
          return { value, row };
        })();
    const user = await this.s.ctx.user(next.coachUserId);
    demand(user, "UNASSIGNED");
    const { status, version, createdAt, updatedAt, ...draft } = next;
    equal(
      assignCoach(
        draft,
        user,
        {
          id: target.value.id,
          gymId: target.value.gymId,
          kind: next.targetKind,
        },
        this.s.ctx.actor,
        createdAt,
      ),
      next,
    );
    demand(
      next.validUntil === undefined || next.validUntil > this.s.ctx.now(),
      "UNASSIGNED",
    );
    const bucket = assignmentBucket(next);
    return [
      ...changes(assignmentRows(next, this.s.ctx.policy)),
      ...(await intervalWrites(
        this.s.db,
        [],
        [bucket],
        undefined,
        interval(next),
      )),
      ...(target.row ? [check(GYM_TABLE, target.row)] : []),
    ];
  }
  async createUnique(value: CoachAssignment) {
    const next = JSON.parse(stable(value)) as CoachAssignment,
      old = await this.s.load(
        "assignment",
        next.gymId,
        next.id,
        "coaches:manage",
      );
    if (old.value) {
      if (stable(old.value) !== stable(next))
        throw new GymStorageError("CONFLICT");
      return old.value;
    }
    await this.s.commit(await this.planCreate(next), old.conditions);
    return next;
  }
  async replace(value: CoachAssignment, expectedVersion: number) {
    const next = JSON.parse(stable(value)) as CoachAssignment,
      old = await this.s.load(
        "assignment",
        next.gymId,
        next.id,
        "coaches:manage",
      );
    demand(old.value, "NOT_FOUND");
    whole(expectedVersion, 1);
    demand(next.version === expectedVersion + 1, "VERSION_CONFLICT");
    if (
      old.value.version === next.version &&
      stable(old.value) === stable(next)
    )
      return old.value;
    update(old.value, next, expectedVersion, this.s.ctx.now());
    equal(
      next.status === "active"
        ? extendAssignment(
            old.value,
            { validUntil: next.validUntil! },
            expectedVersion,
            this.s.ctx.actor,
            next.updatedAt,
          )
        : revokeAssignment(
            old.value,
            expectedVersion,
            this.s.ctx.actor,
            next.updatedAt,
          ),
      next,
    );
    const bucket = assignmentBucket(old.value);
    const deps: TransactWriteItem[] = [];
    if (next.status === "active") {
      const target = await this.s.raw(
        entityKey(next.targetKind, next.gymId, next.targetId),
      );
      demand(target, "NOT_FOUND");
      const resource = decode(
        next.targetKind,
        next.gymId,
        next.targetId,
        target,
        this.s.ctx.policy,
      );
      demand(
        next.targetKind === "schedule"
          ? (resource as ClassSchedule).status !== "archived"
          : (resource as ClassOccurrence).status === "scheduled",
        "INVALID_STATE",
      );
      assignmentMatchesOccurrence(next, resource);
      const user = await this.s.ctx.user(next.coachUserId);
      demand(user, "UNASSIGNED");
      const { status, version, createdAt, updatedAt, ...draft } = next;
      assignCoach(
        draft,
        user,
        { id: next.targetId, gymId: next.gymId, kind: next.targetKind },
        this.s.ctx.actor,
        next.updatedAt,
      );
      deps.push(check(GYM_TABLE, target));
    }
    const writes = [
      ...changes(
        assignmentRows(next, this.s.ctx.policy),
        assignmentRows(old.value, this.s.ctx.policy),
      ),
      ...(await intervalWrites(
        this.s.db,
        [bucket],
        next.status === "active" ? [bucket] : [],
        interval(old.value),
        next.status === "active" ? interval(next) : undefined,
      )),
      ...deps,
    ];
    await this.s.commit(writes, old.conditions);
    return next;
  }
}
export class LocalClassOccurrenceRepository implements ClassOccurrenceRepository {
  constructor(
    private readonly s: GymStore,
    private readonly assignments: LocalCoachAssignmentRepository,
  ) {}
  get(gym: string, id: string) {
    return this.s.get("occurrence", gym, id, "classes:read");
  }
  listByDate(gym: string, date: string, page: PageRequest) {
    localDate(date);
    return this.s.page(
      "occurrence",
      gym,
      `GYM#${gym}#DATE#${date}`,
      "CLASS#",
      `date:${date}`,
      page,
      "classes:read",
    );
  }
  listByCoach(gym: string, coach: string, date: string, page: PageRequest) {
    id(coach);
    localDate(date);
    return this.s.page(
      "occurrence",
      gym,
      `GYM#${gym}#COACH#${coach}#DATE#${date}`,
      "CLASS#",
      `coach:${coach}:${date}`,
      page,
      "classes:read",
    );
  }
  listAvailableByDate(gym: string, date: string, page: PageRequest) {
    localDate(date);
    return this.s.page(
      "occurrence",
      gym,
      `GYM#${gym}#DATE#${date}`,
      "CLASS#",
      `available:${date}`,
      page,
      "classes:read",
      (o) => canAllocate(o, 1, this.s.ctx.policy, this.s.ctx.now()),
    );
  }
  async createUnique(value: ClassOccurrence) {
    return this.create(value);
  }
  /** Solves manual occurrence/assignment bootstrapping in the same transaction, without resource placeholders. */
  async createWithAssignment(
    value: ClassOccurrence,
    assignment: CoachAssignment,
  ) {
    return this.create(value, assignment);
  }
  private async create(value: ClassOccurrence, bundle?: CoachAssignment) {
    const next = JSON.parse(stable(value)) as ClassOccurrence;
    validateOccurrence(next, this.s.ctx.policy);
    const old = await this.s.load(
      "occurrence",
      next.gymId,
      next.id,
      "classes:manage",
    );
    if (old.value) {
      if (stable(old.value) !== stable(next))
        throw new GymStorageError("CONFLICT");
      if (bundle) {
        const a = await this.assignments.get(bundle.gymId, bundle.id);
        demand(a && stable(a) === stable(bundle), "INVALID_STATE");
      }
      return old.value;
    }
    initial(next, this.s.ctx.now());
    demand(
      next.status === "scheduled" &&
        next.allocatedCount === 0 &&
        next.startsAt > this.s.ctx.now(),
      "INVALID_STATE",
    );
    let deps: TransactWriteItem[] = [],
      extra: TransactWriteItem[] = [],
      assigned: CoachAssignment;
    if (bundle) {
      this.s.ctx.authorize(next.gymId, "coaches:manage");
      demand(
        bundle.gymId === next.gymId &&
          bundle.targetKind === "occurrence" &&
          bundle.targetId === next.id &&
          bundle.coachUserId === next.coachUserId,
        "UNASSIGNED",
      );
      extra = await this.assignments.planCreate(bundle, {
        id: next.id,
        gymId: next.gymId,
        kind: "occurrence",
      });
      assigned = bundle;
    } else {
      const a = await this.s.assignment(
        next.scheduleId ? "schedule" : "occurrence",
        next.scheduleId ?? next.id,
        next.coachUserId,
        next.startsAt,
        next.endsAt,
      );
      assigned = a.value;
      deps.push(a.condition);
    }
    if (next.scheduleId) {
      const row = await this.s.raw(
        entityKey("schedule", next.gymId, next.scheduleId),
      );
      demand(row, "NOT_FOUND");
      const schedule = decode(
        "schedule",
        next.gymId,
        next.scheduleId,
        row,
        this.s.ctx.policy,
      );
      demand(schedule.version === next.scheduleVersion, "VERSION_CONFLICT");
      equal(
        generateOccurrence(
          schedule,
          next.localDate,
          assigned,
          this.s.ctx.policy,
          next.createdAt,
          [],
        ),
        next,
      );
      deps.push(check(GYM_TABLE, row));
    } else
      equal(
        createOccurrence(
          {
            id: next.id,
            gymId: next.gymId,
            title: next.title,
            localDate: next.localDate,
            startTime: businessTime(next.startsAt),
            durationMinutes:
              (Date.parse(next.endsAt) - Date.parse(next.startsAt)) / 60000,
            capacity: next.capacity,
            coachUserId: next.coachUserId,
          },
          this.s.ctx.actor,
          assigned,
          this.s.ctx.policy,
          next.createdAt,
          [],
        ),
        next,
      );
    const interval = {
      id: next.id,
      startsAt: next.startsAt,
      endsAt: next.endsAt,
    };
    await this.s.commit(
      [
        ...changes(occurrenceRows(next, this.s.ctx.policy)),
        ...(await intervalWrites(
          this.s.db,
          [],
          coachDays(next),
          undefined,
          interval,
        )),
        ...extra,
        ...deps,
      ],
      old.conditions,
    );
    return next;
  }
  async replace(value: ClassOccurrence, condition: OccurrenceWriteCondition) {
    const next = JSON.parse(stable(value)) as ClassOccurrence,
      old = await this.s.load(
        "occurrence",
        next.gymId,
        next.id,
        "classes:manage",
      );
    demand(old.value, "NOT_FOUND");
    whole(condition.expectedVersion, 1);
    whole(condition.expectedAllocatedCount, 0);
    utc(condition.expectedStartsAt);
    demand(
      ["scheduled", "cancelled", "completed"].includes(
        condition.expectedStatus,
      ),
    );
    demand(next.version === condition.expectedVersion + 1, "VERSION_CONFLICT");
    const prev = old.value;
    validateOccurrence(next, this.s.ctx.policy);
    if (prev.version === next.version && stable(prev) === stable(next))
      return prev;
    update(prev, next, condition.expectedVersion, this.s.ctx.now());
    demand(
      prev.status === condition.expectedStatus &&
        prev.allocatedCount === condition.expectedAllocatedCount &&
        prev.startsAt === condition.expectedStartsAt,
      "VERSION_CONFLICT",
    );
    demand(next.allocatedCount === prev.allocatedCount, "CAPACITY");
    let deps: TransactWriteItem[] = [];
    if (next.status !== prev.status) {
      if (next.status === "cancelled")
        demand(this.s.ctx.now() < prev.startsAt, "PAST_OCCURRENCE");
      equal(
        transitionOccurrence(
          prev,
          next.status as "cancelled" | "completed",
          prev.version,
          this.s.ctx.actor,
          this.s.ctx.policy,
          next.updatedAt,
        ),
        next,
      );
    } else {
      demand(this.s.ctx.now() < prev.startsAt, "PAST_OCCURRENCE");
      const a = await this.s.assignment(
        next.scheduleId ? "schedule" : "occurrence",
        next.scheduleId ?? next.id,
        next.coachUserId,
        next.startsAt,
        next.endsAt,
      );
      deps.push(a.condition);
      equal(
        reviseOccurrence(
          prev,
          {
            localDate: next.localDate,
            startTime: businessTime(next.startsAt),
            durationMinutes:
              (Date.parse(next.endsAt) - Date.parse(next.startsAt)) / 60000,
            capacity: next.capacity,
            coachUserId: next.coachUserId,
          },
          prev.version,
          this.s.ctx.actor,
          a.value,
          this.s.ctx.policy,
          next.updatedAt,
          [],
        ),
        next,
      );
    }
    const prior =
        prev.status === "scheduled"
          ? { id: prev.id, startsAt: prev.startsAt, endsAt: prev.endsAt }
          : undefined,
      nextInterval =
        next.status === "scheduled"
          ? { id: next.id, startsAt: next.startsAt, endsAt: next.endsAt }
          : undefined;
    await this.s.commit(
      [
        ...changes(
          occurrenceRows(next, this.s.ctx.policy),
          occurrenceRows(prev, this.s.ctx.policy),
        ),
        ...(await intervalWrites(
          this.s.db,
          coachDays(prev),
          coachDays(next),
          prior,
          nextInterval,
        )),
        ...deps,
      ],
      old.conditions,
    );
    return next;
  }
}
export function gymRepositories(store: GymStore) {
  const students = new LocalStudentRepository(store),
    schedules = new LocalClassScheduleRepository(store),
    assignments = new LocalCoachAssignmentRepository(store),
    occurrences = new LocalClassOccurrenceRepository(store, assignments);
  return { students, schedules, assignments, occurrences };
}
export async function connectGymRepositories(
  db: LocalGymDatabase,
  options: GymPersistenceContext,
) {
  await db.ready();
  const store = new GymStore(db, options);
  return gymRepositories(store);
}
