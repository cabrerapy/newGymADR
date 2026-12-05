import type { ApplicationUser } from "../../contracts/identity.js";
import type {
  AssignmentDraft,
  CoachAssignment,
} from "../../domain/gym/models.js";
import {
  assignCoach,
  extendAssignment,
  revokeAssignment,
} from "../../domain/gym/assignments.js";
import { exact, id, whole, demand } from "../../domain/gym/validation.js";
import { utc } from "../../domain/gym/time.js";
import type {
  Command,
  EntityRef,
  AdministrativePersistence,
  AdministrativeContext,
} from "./contracts.js";
import type { PageRequest } from "../../domain/gym/repositories.js";
import { AdministrativeServiceBase, validatePage } from "./services.js";
import { AdministrativeError, safely } from "./errors.js";
/** Trusted backend directory only; local resolver is not a verified production identity provider. */
export interface CoachDirectory {
  get(userId: string): Promise<ApplicationUser | null>;
}
export interface AssignmentExtension extends EntityRef {
  readonly expectedVersion: number;
  readonly changes: { readonly validUntil: string };
}
export interface AssignmentRevocation extends EntityRef {
  readonly expectedVersion: number;
}
export type AssignmentQuery = {
  readonly gymId: string;
  readonly page: PageRequest;
} & (
  | { readonly by: "coach"; readonly coachUserId: string }
  | {
      readonly by: "resource";
      readonly targetKind: "schedule" | "occurrence";
      readonly targetId: string;
    }
);
export type AssignmentView = CoachAssignment & {
  readonly lifecycle: "effective" | "upcoming" | "expired" | "revoked";
};
export function assignmentView(
  value: CoachAssignment,
  now: string,
): AssignmentView {
  utc(now);
  return {
    ...value,
    lifecycle:
      value.status === "revoked"
        ? "revoked"
        : value.validUntil !== undefined && value.validUntil <= now
          ? "expired"
          : value.validFrom > now
            ? "upcoming"
            : "effective",
  };
}
export class CoachAssignmentServices extends AdministrativeServiceBase {
  constructor(
    persistence: AdministrativePersistence,
    context: AdministrativeContext,
    private readonly directory: CoachDirectory,
  ) {
    super(persistence, context);
  }
  private async resource(
    value: Pick<
      AssignmentDraft,
      "gymId" | "targetKind" | "targetId" | "coachUserId"
    >,
  ) {
    demand(["schedule", "occurrence"].includes(value.targetKind));
    id(value.targetId);
    const r = await this.persistence.readAssignmentResource(
      value.gymId,
      value.targetKind,
      value.targetId,
    );
    if (!r) throw new AdministrativeError("NOT_FOUND");
    demand(
      r.gymId === value.gymId &&
        r.kind === value.targetKind &&
        r.id === value.targetId,
      "GYM_MISMATCH",
    );
    demand(
      value.targetKind === "schedule"
        ? r.status !== "archived"
        : r.status === "scheduled",
      "INVALID_STATE",
    );
    // An administrative link never substitutes the responsible coach of an existing occurrence.
    if (value.targetKind === "occurrence")
      demand(r.coachUserId === value.coachUserId, "UNASSIGNED");
    return { id: r.id, gymId: r.gymId, kind: r.kind };
  }
  createAssignment(command: Command<AssignmentDraft>) {
    return this.command(
      "assignment.create",
      command,
      "coaches:manage",
      async (v, r) => {
        exact(
          v,
          ["id", "gymId", "coachUserId", "targetKind", "targetId", "validFrom"],
          ["validUntil"],
        );
        id(v.coachUserId);
        utc(v.validFrom);
        if (v.validUntil !== undefined) {
          utc(v.validUntil);
          demand(
            v.validUntil > v.validFrom && v.validUntil > this.now(),
            "INVALID_DATE",
          );
        }
        if (await r.assignments.get(v.gymId, v.id))
          throw new AdministrativeError("DUPLICATE");
        const target = await this.resource(v),
          user = await this.directory.get(v.coachUserId);
        demand(user, "UNASSIGNED");
        return r.assignments.createUnique(
          assignCoach(v, user, target, this.context.actor, this.now()),
        );
      },
    );
  }
  getAssignment(value: EntityRef) {
    return safely(async () => {
      this.ref(value);
      this.authorize(value.gymId, "coaches:read");
      const a = await this.persistence.assignments.get(value.gymId, value.id);
      if (!a) throw new AdministrativeError("NOT_FOUND");
      return assignmentView(a, this.now());
    });
  }
  listAssignments(value: AssignmentQuery) {
    return safely(async () => {
      exact(
        value,
        ["gymId", "page", "by"],
        ["coachUserId", "targetKind", "targetId"],
      );
      exact(
        value,
        ["gymId", "page", "by"],
        value.by === "coach" ? ["coachUserId"] : ["targetKind", "targetId"],
      );
      this.authorize(value.gymId, "coaches:read");
      validatePage(value.page);
      const now = this.now();
      let result;
      if (value.by === "coach") {
        id(value.coachUserId);
        result = await this.persistence.assignments.listByCoach(
          value.gymId,
          value.coachUserId,
          value.page,
        );
      } else {
        demand(value.by === "resource");
        demand(["schedule", "occurrence"].includes(value.targetKind));
        id(value.targetId);
        result = await this.persistence.assignments.listByTarget(
          value.gymId,
          value.targetKind,
          value.targetId,
          value.page,
        );
      }
      return {
        ...result,
        items: result.items.map((v) => assignmentView(v, now)),
      };
    });
  }
  extendAssignment(command: Command<AssignmentExtension>) {
    return this.command(
      "assignment.extend",
      command,
      "coaches:manage",
      async (v, r) => {
        exact(v, ["id", "gymId", "expectedVersion", "changes"]);
        exact(v.changes, ["validUntil"]);
        whole(v.expectedVersion, 1);
        const old = await r.assignments.get(v.gymId, v.id);
        if (!old) throw new AdministrativeError("NOT_FOUND");
        const next = extendAssignment(
          old,
          v.changes,
          v.expectedVersion,
          this.context.actor,
          this.now(),
        );
        await this.resource(next);
        const user = await this.directory.get(next.coachUserId);
        demand(user, "UNASSIGNED");
        const { status, createdAt, updatedAt, version, ...draft } = next;
        assignCoach(
          draft,
          user,
          { id: next.targetId, gymId: next.gymId, kind: next.targetKind },
          this.context.actor,
          this.now(),
        );
        return r.assignments.replace(next, v.expectedVersion);
      },
    );
  }
  revokeAssignment(command: Command<AssignmentRevocation>) {
    return this.command(
      "assignment.revoke",
      command,
      "coaches:manage",
      async (v, r) => {
        exact(v, ["id", "gymId", "expectedVersion"]);
        whole(v.expectedVersion, 1);
        const old = await r.assignments.get(v.gymId, v.id);
        if (!old) throw new AdministrativeError("NOT_FOUND");
        return r.assignments.replace(
          revokeAssignment(
            old,
            v.expectedVersion,
            this.context.actor,
            this.now(),
          ),
          v.expectedVersion,
        );
      },
    );
  }
}
