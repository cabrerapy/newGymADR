import {
  administrativeCapabilities as capabilities,
  administrativeKey,
  decodeAdministrativeEvidence,
  type Evidence,
} from "./administrative-evidence.js";
export { administrativeKey } from "./administrative-evidence.js";
import { createHash } from "node:crypto";
import type {
  AdministrativePersistence,
  CommandIntent,
  MutationResult,
  Repositories,
} from "../../application/gym/contracts.js";
import { AdministrativeError } from "../../application/gym/errors.js";
import type {
  Student,
  ClassSchedule,
  CoachAssignment,
} from "../../domain/gym/models.js";
import { demand, id, GymDomainError } from "../../domain/gym/validation.js";
import { GymStore } from "./store.js";
import { gymRepositories } from "./repositories.js";
import {
  GYM_TABLE,
  LocalGymDatabase,
  GymStorageError,
  type Row,
} from "./database.js";
import type { GymPersistenceContext } from "./context.js";
import { record, stable, put, entityKey, decode } from "./codec.js";
export class LocalAdministrativePersistence implements AdministrativePersistence {
  readonly students;
  readonly schedules;
  readonly assignments;
  private readonly options: GymPersistenceContext;
  constructor(
    private readonly db: LocalGymDatabase,
    options: GymPersistenceContext,
  ) {
    this.options = {
      ...options,
      actor: structuredClone(options.actor),
      fence: structuredClone(options.fence),
      policy: Object.freeze({ ...options.policy }),
    };
    const repos = gymRepositories(new GymStore(db, this.options));
    this.students = repos.students;
    this.schedules = repos.schedules;
    this.assignments = repos.assignments;
  }
  async readAssignmentResource(
    gym: string,
    kind: "schedule" | "occurrence",
    id: string,
  ) {
    demand(["schedule", "occurrence"].includes(kind));
    const value = await new GymStore(this.db, this.options).get(
      kind,
      gym,
      id,
      "coaches:read",
    );
    return value
      ? {
          id: value.id,
          gymId: value.gymId,
          kind,
          status: value.status,
          coachUserId: value.coachUserId,
        }
      : null;
  }
  async execute(
    intent: CommandIntent,
    work: (
      repos: Repositories,
    ) => Promise<Student | ClassSchedule | CoachAssignment>,
  ): Promise<MutationResult> {
    const cap = capabilities[intent.kind];
    demand(cap);
    id(intent.targetId);
    demand(intent.gymId === this.db.gymId, "GYM_MISMATCH");
    const at = administrativeKey(intent),
      digest = createHash("sha256").update(stable(intent.input)).digest("hex");
    const base = new GymStore(this.db, this.options);
    const inspect = async () => {
      try {
        return await base.ctx.snapshot(cap, [{ table: GYM_TABLE, key: at }]);
      } catch (e) {
        if (
          (e instanceof GymDomainError && e.code === "FORBIDDEN") ||
          (e && typeof e === "object" && "code" in e && e.code === "DENIED")
        )
          throw new AdministrativeError("AUTHORIZATION_REVOKED");
        throw e;
      }
    };
    const result = (row: Row): MutationResult => {
      const e = decodeAdministrativeEvidence(row, at);
      if (
        e.kind !== intent.kind ||
        e.operationId !== intent.operationId ||
        e.digest !== digest ||
        e.targetId !== intent.targetId ||
        e.actorId !== base.ctx.actor.user!.id
      )
        throw new AdministrativeError("IDEMPOTENCY_CONFLICT");
      if (e.generation !== base.ctx.fence.generation)
        throw new AdministrativeError("AUTHORIZATION_REVOKED");
      return {
        id: e.targetId,
        gymId: intent.gymId,
        version: e.version,
        replayed: true,
      };
    };
    const initial = await inspect();
    if (initial.items[0]) return result(initial.items[0]);
    let committed: MutationResult | undefined;
    const store = new GymStore(this.db, this.options, (writes) => {
      demand(!committed);
      const kind = intent.kind.startsWith("student.")
        ? "student"
        : intent.kind.startsWith("assignment.")
          ? "assignment"
          : "schedule";
      const target = entityKey(kind, intent.gymId, intent.targetId);
      const row = writes
        .map((w) => w.Put?.Item)
        .find(
          (r) =>
            r &&
            stable(r.PK) === stable(target.PK) &&
            stable(r.SK) === stable(target.SK),
        );
      demand(row);
      const entity = decode(
        kind,
        intent.gymId,
        intent.targetId,
        row,
        base.ctx.policy,
      );
      const evidence: Evidence = {
        kind: intent.kind,
        operationId: intent.operationId,
        digest,
        actorId: base.ctx.actor.user!.id,
        generation: base.ctx.fence.generation,
        targetId: entity.id,
        version: entity.version,
        at: base.ctx.now(),
      };
      committed = {
        id: entity.id,
        gymId: entity.gymId,
        version: entity.version,
        replayed: false,
      };
      return [put(record(at, "gym-admin-evidence-v1", evidence, 1))];
    });
    try {
      await work(gymRepositories(store));
      if (!committed) throw new AdministrativeError("TRANSACTION_CONFLICT");
      return committed;
    } catch (e) {
      // Only confirmed conditional failures are reconciled automatically. Uncertain transport stays explicit.
      if (
        (e instanceof GymStorageError && e.code === "CONFLICT") ||
        (e instanceof GymDomainError &&
          ["DUPLICATE", "VERSION_CONFLICT"].includes(e.code)) ||
        (e instanceof AdministrativeError &&
          ["DUPLICATE", "VERSION_CONFLICT"].includes(e.code))
      ) {
        const latest = await inspect();
        if (latest.items[0]) return result(latest.items[0]);
      }
      if (e instanceof GymDomainError && e.code === "FORBIDDEN")
        throw new AdministrativeError("AUTHORIZATION_REVOKED");
      throw e;
    }
  }
}
export async function connectAdministrativePersistence(
  db: LocalGymDatabase,
  options: GymPersistenceContext,
) {
  await db.ready();
  return new LocalAdministrativePersistence(db, options);
}
