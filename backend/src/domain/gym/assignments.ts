import { authorize } from "../../authorization/authorize.js";
import { demand, id, whole, exact } from "./validation.js";
import { utc, metadata } from "./time.js";
import { requireAdmin } from "./access.js";
import type {
  AssignmentDraft,
  CoachAssignment,
  DomainActor,
  CoachUser,
  ClassOccurrence,
} from "./models.js";
export function validateAssignment(a: CoachAssignment) {
  exact(
    a,
    [
      "id",
      "gymId",
      "coachUserId",
      "targetKind",
      "targetId",
      "validFrom",
      "status",
      "createdAt",
      "updatedAt",
      "version",
    ],
    ["validUntil"],
  );
  for (const ref of [a.id, a.gymId, a.coachUserId, a.targetId]) id(ref);
  utc(a.validFrom);
  if (a.validUntil !== undefined) {
    utc(a.validUntil);
    demand(a.validUntil > a.validFrom, "INVALID_DATE");
  }
  metadata(a.createdAt, a.updatedAt, a.version);
  demand(
    ["schedule", "occurrence"].includes(a.targetKind) &&
      ["active", "revoked"].includes(a.status),
  );
}
export function assignCoach(
  value: AssignmentDraft,
  coach: CoachUser,
  target: {
    readonly id: string;
    readonly gymId: string;
    readonly kind: "schedule" | "occurrence";
  },
  actor: DomainActor,
  now: string,
): CoachAssignment {
  exact(
    value,
    ["id", "gymId", "coachUserId", "targetKind", "targetId", "validFrom"],
    ["validUntil"],
  );
  utc(now);
  requireAdmin(actor, value.gymId, "coaches:manage");
  demand(
    coach.gymId === value.gymId && target.gymId === value.gymId,
    "GYM_MISMATCH",
  );
  demand(
    coach.id === value.coachUserId &&
      coach.status === "active" &&
      coach.effectiveRole === "COACH" &&
      coach.roles.includes("COACH"),
    "UNASSIGNED",
  );
  demand(
    target.id === value.targetId && target.kind === value.targetKind,
    "UNASSIGNED",
  );
  const result = {
    ...value,
    status: "active" as const,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  validateAssignment(result);
  return Object.freeze(result);
}
export function assignmentCovers(
  a: CoachAssignment,
  context: {
    readonly gymId: string;
    readonly coachUserId: string;
    readonly targetKind: "schedule" | "occurrence";
    readonly targetId: string;
    readonly startsAt: string;
    readonly endsAt: string;
  },
): boolean {
  validateAssignment(a);
  utc(context.startsAt);
  utc(context.endsAt);
  return (
    context.startsAt < context.endsAt &&
    a.status === "active" &&
    a.gymId === context.gymId &&
    a.coachUserId === context.coachUserId &&
    a.targetKind === context.targetKind &&
    a.targetId === context.targetId &&
    a.validFrom <= context.startsAt &&
    (a.validUntil === undefined || a.validUntil >= context.endsAt)
  );
}
export function revokeAssignment(
  a: CoachAssignment,
  expectedVersion: number,
  actor: DomainActor,
  now: string,
): CoachAssignment {
  validateAssignment(a);
  requireAdmin(actor, a.gymId, "coaches:manage");
  whole(expectedVersion, 1);
  utc(now);
  demand(expectedVersion === a.version, "VERSION_CONFLICT");
  demand(a.status === "active", "INVALID_STATE");
  demand(now >= a.updatedAt, "INVALID_DATE");
  const result = {
    ...a,
    status: "revoked" as const,
    updatedAt: now,
    version: a.version + 1,
  };
  validateAssignment(result);
  return Object.freeze(result);
}
/** Extend a still-effective finite window only; never rewrite earlier responsibility. */
export function extendAssignment(
  a: CoachAssignment,
  changes: { readonly validUntil: string },
  expectedVersion: number,
  actor: DomainActor,
  now: string,
): CoachAssignment {
  validateAssignment(a);
  requireAdmin(actor, a.gymId, "coaches:manage");
  exact(changes, ["validUntil"]);
  whole(expectedVersion, 1);
  utc(now);
  utc(changes.validUntil);
  demand(a.version === expectedVersion, "VERSION_CONFLICT");
  demand(
    a.status === "active" && a.validUntil !== undefined && a.validUntil > now,
    "INVALID_STATE",
  );
  demand(now >= a.updatedAt, "INVALID_DATE");
  demand(changes.validUntil > a.validUntil, "INVALID_DATE");
  const next = {
    ...a,
    validUntil: changes.validUntil,
    version: a.version + 1,
    updatedAt: now,
  };
  validateAssignment(next);
  return Object.freeze(next);
}
export function canCoachReadOccurrence(
  actor: DomainActor,
  o: ClassOccurrence,
  a: CoachAssignment,
): boolean {
  if (
    !actor.identity ||
    actor.user?.effectiveRole !== "COACH" ||
    o.coachUserId !== actor.user.id
  )
    return false;
  const valid = assignmentCovers(a, {
    gymId: o.gymId,
    coachUserId: o.coachUserId,
    targetKind: a.targetKind,
    targetId: a.targetKind === "schedule" ? (o.scheduleId ?? "") : o.id,
    startsAt: o.startsAt,
    endsAt: o.endsAt,
  });
  return (
    valid &&
    authorize({
      ...actor,
      requiredCapability: "classes:read",
      requiredScope: "assigned",
      resource: { gymId: o.gymId, assignedCoachIds: [a.coachUserId] },
    }).allowed
  );
}
