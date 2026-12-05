import { exact, id, whole, demand } from "../../domain/gym/validation.js";
import { authorize } from "../../authorization/authorize.js";
import { AdministrativeError, safely } from "./errors.js";
import type { AdministrativeContext, CommandKind } from "./contracts.js";
import type { Page, PageRequest } from "../../domain/gym/repositories.js";
export type DiagnosticKind =
  "student" | "schedule" | "assignment" | "occurrence";
export interface OperationRef {
  readonly kind: CommandKind;
  readonly operationId: string;
}
export interface EvidenceRef extends OperationRef {
  readonly gymId: string;
}
export interface EvidenceSummary extends OperationRef {
  readonly targetId: string;
  readonly version: number;
  readonly at: string;
  readonly generation: number;
}
export interface EntitySummary {
  readonly kind: DiagnosticKind;
  readonly id: string;
  readonly version: number;
  readonly status: string;
}
export type DiagnosticStatus =
  "CONSISTENT" | "INCONSISTENT" | "INCOMPLETE" | "INDETERMINATE";
export type DiagnosticReason =
  | "MALFORMED_RECORD"
  | "GYM_REFERENCE_MISMATCH"
  | "OPERATION_REFERENCE_MISMATCH"
  | "ENTITY_REFERENCE_MISMATCH"
  | "ENTITY_MISSING"
  | "RECEIPT_NOT_OBSERVED"
  | "NO_OPERATION_PROVENANCE"
  | "VERSION_BEHIND_RECEIPT"
  | "DUPLICATE_ACCEPTANCE"
  | "REVOCATION_STATE_MISMATCH"
  | "VERSION_AFTER_TERMINAL"
  | "TARGET_REFERENCE_INVALID"
  | "AUXILIARY_RECORD_MISSING"
  | "HISTORICAL_GENERATION"
  | "OBSERVATION_CHANGED"
  | "STORAGE_UNAVAILABLE";
export interface DiagnosticRequest {
  readonly gymId: string;
  readonly entity: { readonly kind: DiagnosticKind; readonly id: string };
  readonly operations: readonly OperationRef[];
}
export interface DiagnosticResult {
  readonly status: DiagnosticStatus;
  readonly reasons: readonly DiagnosticReason[];
  readonly scope: "OBSERVED_RECORDS_ONLY";
  readonly atomic: boolean;
  readonly entity?: EntitySummary;
  readonly receipts: readonly EvidenceSummary[];
}
export interface Observation {
  readonly entity: EntitySummary | null;
  readonly entityPresent?: boolean;
  readonly receipts: readonly (EvidenceSummary | null)[];
  readonly generation: number;
  readonly issues?: readonly DiagnosticReason[];
  readonly unavailable?: boolean;
  readonly changed?: boolean;
}
export const entityForOperation = (kind: CommandKind): DiagnosticKind =>
  kind.startsWith("student.")
    ? "student"
    : kind.startsWith("assignment.")
      ? "assignment"
      : "schedule";
export const diagnosticCapability = (kind: DiagnosticKind) =>
  kind === "student"
    ? "students:read"
    : kind === "schedule"
      ? "schedules:read"
      : kind === "assignment"
        ? "coaches:read"
        : "classes:read";
export const operationKinds: readonly CommandKind[] = [
  "student.create",
  "student.profile",
  "student.status",
  "schedule.create",
  "schedule.draft",
  "assignment.create",
  "assignment.extend",
  "assignment.revoke",
];
/** Pure bounded findings, never a statement that complete history has been inspected. */
export function evaluateDiagnostic(
  request: DiagnosticRequest,
  o: Observation,
): DiagnosticResult {
  const reasons = new Set<DiagnosticReason>(o.issues ?? []),
    receipts = o.receipts.filter((v): v is EvidenceSummary => v !== null);
  const result = (
    status: DiagnosticStatus,
    atomic = true,
  ): DiagnosticResult => ({
    status,
    reasons: [...reasons],
    scope: "OBSERVED_RECORDS_ONLY",
    atomic,
    ...(o.entity ? { entity: o.entity } : {}),
    receipts,
  });
  if (
    o.unavailable ||
    (!o.changed && o.receipts.length !== request.operations.length)
  ) {
    reasons.add("STORAGE_UNAVAILABLE");
    return result("INDETERMINATE", false);
  }
  if (o.changed) {
    reasons.add("OBSERVATION_CHANGED");
    return result("INDETERMINATE", false);
  }
  const serious: DiagnosticReason[] = [
    "MALFORMED_RECORD",
    "GYM_REFERENCE_MISMATCH",
    "OPERATION_REFERENCE_MISMATCH",
    "ENTITY_REFERENCE_MISMATCH",
    "TARGET_REFERENCE_INVALID",
    "REVOCATION_STATE_MISMATCH",
  ];
  for (let i = 0; i < o.receipts.length; i++) {
    const r = o.receipts[i];
    if (!r) {
      reasons.add("RECEIPT_NOT_OBSERVED");
      continue;
    }
    const expected = request.operations[i];
    if (
      !expected ||
      r.kind !== expected.kind ||
      r.operationId !== expected.operationId
    )
      reasons.add("OPERATION_REFERENCE_MISMATCH");
    if (
      entityForOperation(r.kind) !== request.entity.kind ||
      r.targetId !== request.entity.id
    )
      reasons.add("ENTITY_REFERENCE_MISMATCH");
  }
  const current = receipts.filter((r) => r.generation === o.generation);
  if (receipts.some((r) => r.generation !== o.generation))
    reasons.add("HISTORICAL_GENERATION");
  if (!o.entity) {
    if (!o.entityPresent) reasons.add("ENTITY_MISSING");
    return result(
      current.length || serious.some((r) => reasons.has(r))
        ? "INCONSISTENT"
        : "INCOMPLETE",
    );
  }
  for (const r of current) {
    if (r.version > o.entity.version) reasons.add("VERSION_BEHIND_RECEIPT");
    if (r.kind === "assignment.revoke") {
      if (o.entity.status !== "revoked")
        reasons.add("REVOCATION_STATE_MISMATCH");
      if (o.entity.version > r.version) reasons.add("VERSION_AFTER_TERMINAL");
    }
  }
  const seen = new Set<string>();
  for (const r of current) {
    const k = `${entityForOperation(r.kind)}:${r.targetId}:${r.version}`;
    if (seen.has(k)) reasons.add("DUPLICATE_ACCEPTANCE");
    seen.add(k);
  }
  if (
    serious.some((r) => reasons.has(r)) ||
    [
      "VERSION_BEHIND_RECEIPT",
      "DUPLICATE_ACCEPTANCE",
      "VERSION_AFTER_TERMINAL",
    ].some((r) => reasons.has(r as DiagnosticReason))
  )
    return result("INCONSISTENT");
  if (
    reasons.has("RECEIPT_NOT_OBSERVED") ||
    reasons.has("AUXILIARY_RECORD_MISSING")
  )
    return result("INCOMPLETE");
  if (request.operations.length === 0) {
    reasons.add("NO_OPERATION_PROVENANCE");
    return result("INDETERMINATE");
  }
  if (reasons.has("HISTORICAL_GENERATION")) return result("INDETERMINATE");
  return result("CONSISTENT");
}
export interface EvidenceQueries {
  get(ref: EvidenceRef): Promise<EvidenceSummary | null>;
  list(input: {
    gymId: string;
    kind: CommandKind;
    page: PageRequest;
  }): Promise<Page<EvidenceSummary>>;
  diagnose(input: DiagnosticRequest): Promise<DiagnosticResult>;
}
export class AdministrativeEvidenceServices {
  private readonly context: AdministrativeContext;
  constructor(
    private readonly queries: EvidenceQueries,
    context: AdministrativeContext,
  ) {
    this.context = { ...context, actor: structuredClone(context.actor) };
  }
  private permit(gym: string, kind: DiagnosticKind) {
    id(gym);
    demand(gym === this.context.gymId, "GYM_MISMATCH");
    const d = authorize({
      ...this.context.actor,
      requiredCapability: diagnosticCapability(kind),
      requiredScope: "gym",
      resource: { gymId: gym },
    });
    demand(d.allowed && d.effectiveRole === "ADMIN", "FORBIDDEN");
  }
  private operation(ref: OperationRef) {
    exact(ref, ["kind", "operationId"]);
    demand(operationKinds.includes(ref.kind));
    id(ref.operationId);
  }
  getEvidence(ref: EvidenceRef) {
    return safely(async () => {
      exact(ref, ["gymId", "kind", "operationId"]);
      this.operation({ kind: ref.kind, operationId: ref.operationId });
      this.permit(ref.gymId, entityForOperation(ref.kind));
      const value = await this.queries.get({ ...ref });
      if (!value) throw new AdministrativeError("NOT_FOUND");
      return value;
    });
  }
  listEvidence(input: { gymId: string; kind: CommandKind; page: PageRequest }) {
    return safely(async () => {
      exact(input, ["gymId", "kind", "page"]);
      demand(operationKinds.includes(input.kind));
      exact(input.page, ["limit"], ["cursor"]);
      whole(input.page.limit, 1, 20);
      if (input.page.cursor !== undefined)
        demand(
          typeof input.page.cursor === "string" &&
            input.page.cursor.length < 4096,
        );
      this.permit(input.gymId, entityForOperation(input.kind));
      return this.queries.list(structuredClone(input));
    });
  }
  diagnose(input: DiagnosticRequest) {
    return safely(async () => {
      exact(input, ["gymId", "entity", "operations"]);
      exact(input.entity, ["kind", "id"]);
      demand(
        ["student", "schedule", "assignment", "occurrence"].includes(
          input.entity.kind,
        ),
      );
      id(input.entity.id);
      demand(Array.isArray(input.operations) && input.operations.length <= 8);
      demand(Object.getPrototypeOf(input.operations) === Array.prototype);
      demand(
        Reflect.ownKeys(input.operations).every(
          (k) =>
            k === "length" ||
            (typeof k === "string" &&
              /^(0|[1-9][0-9]*)$/.test(k) &&
              Number(k) < input.operations.length &&
              "value" in
                (Object.getOwnPropertyDescriptor(input.operations, k) ?? {})),
        ),
      );
      for (let i = 0; i < input.operations.length; i++)
        demand(Object.hasOwn(input.operations, i));
      const seen = new Set<string>();
      for (const r of input.operations) {
        this.operation(r);
        const key = `${r.kind}:${r.operationId}`;
        demand(!seen.has(key));
        seen.add(key);
        this.permit(input.gymId, entityForOperation(r.kind));
      }
      this.permit(input.gymId, input.entity.kind);
      return this.queries.diagnose(structuredClone(input));
    });
  }
}
