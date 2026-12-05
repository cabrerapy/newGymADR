import { authorize } from "../../authorization/authorize.js";
import {
  exact,
  id,
  whole,
  demand,
  label,
} from "../../domain/gym/validation.js";
import {
  registerStudent,
  reviseStudent,
  changeStudentStatus,
} from "../../domain/gym/students.js";
import { createSchedule, reviseSchedule } from "../../domain/gym/classes.js";
import { utc } from "../../domain/gym/time.js";
import { AdministrativeError, safely } from "./errors.js";
import type {
  AdministrativePersistence,
  AdministrativeContext,
  Command,
  EntityRef,
  StudentCreation,
  StudentEdit,
  StudentTransition,
  StudentList,
  ScheduleList,
  ScheduleEdit,
  ScheduleDraft,
  CommandKind,
  StudentSummary,
  Repositories,
} from "./contracts.js";
import type { Student, DomainCapability } from "../../domain/gym/models.js";
function summary(s: Student): StudentSummary {
  return {
    id: s.id,
    gymId: s.gymId,
    givenName: s.givenName,
    familyName: s.familyName,
    status: s.status,
    version: s.version,
  };
}
export class AdministrativeServiceBase {
  protected readonly context: AdministrativeContext;
  constructor(
    protected readonly persistence: AdministrativePersistence,
    context: AdministrativeContext,
  ) {
    this.context = {
      ...context,
      actor: structuredClone(context.actor),
      policy: Object.freeze({ ...context.policy }),
    };
  }
  protected authorize(
    gym: string,
    cap: DomainCapability | "students:read" | "schedules:read" | "coaches:read",
  ) {
    id(gym);
    demand(gym === this.context.gymId, "GYM_MISMATCH");
    const decision = authorize({
      ...this.context.actor,
      requiredCapability: cap,
      requiredScope: "gym",
      resource: { gymId: gym },
    });
    demand(decision.allowed && decision.effectiveRole === "ADMIN", "FORBIDDEN");
  }
  protected now() {
    const t = this.context.now();
    utc(t);
    return t;
  }
  protected ref(value: EntityRef) {
    exact(value, ["gymId", "id"]);
    id(value.id);
  }
  protected command<T extends EntityRef>(
    kind: CommandKind,
    command: Command<T>,
    cap: DomainCapability,
    work: (
      value: T,
      repos: Repositories,
    ) => Promise<
      | Student
      | import("../../domain/gym/models.js").ClassSchedule
      | import("../../domain/gym/models.js").CoachAssignment
    >,
  ) {
    return safely(async () => {
      safeInput(command);
      exact(command, ["operationId", "input"]);
      id(command.operationId);
      demand(command.input && typeof command.input === "object");
      id(command.input.id);
      this.authorize(command.input.gymId, cap);
      // Freeze the exact caller input before any asynchronous dependency; no TOCTOU mutation.
      const value = structuredClone(command.input);
      const data = value as unknown as Record<string, unknown>;
      if (kind === "student.create") {
        exact(data, ["id", "gymId", "givenName", "familyName"], ["contact"]);
        data.givenName = label(data.givenName);
        data.familyName = label(data.familyName);
      }
      if (kind === "student.profile" || kind === "schedule.draft") {
        exact(data, ["gymId", "id", "expectedVersion", "changes"]);
        const changes = data.changes;
        if (kind === "student.profile") {
          exact(changes, [], ["givenName", "familyName", "contact"]);
          for (const field of ["givenName", "familyName"])
            if (Object.hasOwn(changes, field))
              changes[field] = label(changes[field]);
        } else {
          exact(
            changes,
            [],
            [
              "title",
              "weekday",
              "startTime",
              "durationMinutes",
              "capacity",
              "coachUserId",
              "validFrom",
              "validUntil",
              "timeZone",
            ],
          );
          if (Object.hasOwn(changes, "title"))
            changes.title = label(changes.title, 120);
        }
      }
      if (kind === "schedule.create") data.title = label(data.title, 120);
      return this.persistence.execute(
        {
          kind,
          operationId: command.operationId,
          gymId: value.gymId,
          targetId: value.id,
          input: value,
        },
        (repos) => work(value, repos),
      );
    });
  }
}
export class AdministrativeServices extends AdministrativeServiceBase {
  createStudent(command: Command<StudentCreation>) {
    return this.command(
      "student.create",
      command,
      "students:create",
      async (v, r) => {
        exact(v, ["id", "gymId", "givenName", "familyName"], ["contact"]);
        const old = await r.students.get(v.gymId, v.id);
        if (old) throw new AdministrativeError("DUPLICATE");
        return r.students.createUnique(
          registerStudent(v, this.context.actor, this.now(), {
            byId: null,
            byUser: null,
          }),
        );
      },
    );
  }
  getStudent(value: EntityRef) {
    return safely(async () => {
      this.ref(value);
      this.authorize(value.gymId, "students:read");
      const s = await this.persistence.students.get(value.gymId, value.id);
      if (!s) throw new AdministrativeError("NOT_FOUND");
      return summary(s);
    });
  }
  listStudents(value: StudentList) {
    return safely(async () => {
      exact(value, ["gymId", "page"], ["status"]);
      this.authorize(value.gymId, "students:read");
      validatePage(value.page);
      const result = await this.persistence.students.listByGym(
        value.gymId,
        value.page,
        value.status,
      );
      return { ...result, items: result.items.map(summary) };
    });
  }
  updateStudent(command: Command<StudentEdit>) {
    return this.command(
      "student.profile",
      command,
      "students:update",
      async (v, r) => {
        exact(v, ["gymId", "id", "expectedVersion", "changes"]);
        whole(v.expectedVersion, 1);
        const s = await r.students.get(v.gymId, v.id);
        if (!s) throw new AdministrativeError("NOT_FOUND");
        return r.students.replace(
          reviseStudent(
            s,
            v.changes,
            v.expectedVersion,
            this.context.actor,
            this.now(),
          ),
          v.expectedVersion,
        );
      },
    );
  }
  transitionStudent(command: Command<StudentTransition>) {
    return this.command(
      "student.status",
      command,
      "students:update",
      async (v, r) => {
        exact(v, ["gymId", "id", "expectedVersion", "status"]);
        const s = await r.students.get(v.gymId, v.id);
        if (!s) throw new AdministrativeError("NOT_FOUND");
        return r.students.replace(
          changeStudentStatus(
            s,
            v.status,
            v.expectedVersion,
            this.context.actor,
            this.now(),
          ),
          v.expectedVersion,
        );
      },
    );
  }
  createDraft(command: Command<ScheduleDraft>) {
    return this.command(
      "schedule.create",
      command,
      "schedules:manage",
      async (v, r) => {
        const old = await r.schedules.get(v.gymId, v.id);
        if (old) throw new AdministrativeError("DUPLICATE");
        return r.schedules.createUnique(
          createSchedule(
            v,
            this.context.actor,
            this.context.policy,
            this.now(),
          ),
        );
      },
    );
  }
  getSchedule(value: EntityRef) {
    return safely(async () => {
      this.ref(value);
      this.authorize(value.gymId, "schedules:read");
      const s = await this.persistence.schedules.get(value.gymId, value.id);
      if (!s) throw new AdministrativeError("NOT_FOUND");
      return s;
    });
  }
  listSchedules(value: ScheduleList) {
    return safely(async () => {
      exact(value, ["gymId", "page"], ["weekday"]);
      this.authorize(value.gymId, "schedules:read");
      validatePage(value.page);
      return this.persistence.schedules.listByGym(
        value.gymId,
        value.page,
        value.weekday,
      );
    });
  }
  updateDraft(command: Command<ScheduleEdit>) {
    return this.command(
      "schedule.draft",
      command,
      "schedules:manage",
      async (v, r) => {
        exact(v, ["gymId", "id", "expectedVersion", "changes"]);
        whole(v.expectedVersion, 1);
        const s = await r.schedules.get(v.gymId, v.id);
        if (!s) throw new AdministrativeError("NOT_FOUND");
        demand(s.status === "draft", "INVALID_STATE");
        return r.schedules.replace(
          reviseSchedule(
            s,
            v.changes,
            v.expectedVersion,
            this.context.actor,
            this.context.policy,
            this.now(),
          ),
          v.expectedVersion,
        );
      },
    );
  }
}
export function validatePage(value: unknown) {
  exact(value, ["limit"], ["cursor"]);
  whole(value.limit, 1, 20);
  if (value.cursor !== undefined)
    demand(typeof value.cursor === "string" && value.cursor.length < 4096);
}
/** Plain bounded data only. Reject getters/symbols/cycles before cloning or hashing. */
function safeInput(value: unknown, depth = 0, seen = new Set<object>()) {
  demand(depth < 8);
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") {
    demand(value.length <= 65536);
    return;
  }
  if (typeof value === "number") {
    demand(Number.isFinite(value));
    return;
  }
  demand(value && typeof value === "object" && !seen.has(value));
  seen.add(value);
  exact(value, [], Object.keys(value));
  demand(Object.keys(value).length <= 32);
  for (const v of Object.values(value)) safeInput(v, depth + 1, seen);
  seen.delete(value);
}
