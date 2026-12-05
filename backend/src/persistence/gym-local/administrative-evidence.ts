import type { CommandIntent } from "../../application/gym/contracts.js";
import { demand, exact, id, whole } from "../../domain/gym/validation.js";
import { utc } from "../../domain/gym/time.js";
import { GymStorageError, type Row } from "./database.js";
import { key, parse } from "./codec.js";
export const administrativeCapabilities = {
  "student.create": "students:create",
  "student.profile": "students:update",
  "student.status": "students:update",
  "schedule.create": "schedules:manage",
  "schedule.draft": "schedules:manage",
  "assignment.create": "coaches:manage",
  "assignment.extend": "coaches:manage",
  "assignment.revoke": "coaches:manage",
} as const;
/** One immutable record is both the command receipt and minimal durable audit evidence. */
export function administrativeKey(
  intent: Pick<CommandIntent, "gymId" | "kind" | "operationId">,
) {
  id(intent.gymId);
  id(intent.operationId);
  demand(Object.hasOwn(administrativeCapabilities, intent.kind));
  return key(
    intent.gymId,
    `OP#${intent.operationId}`,
    `GYM#${intent.gymId}#ADMIN#${intent.kind}`,
  );
}
export interface Evidence {
  kind: CommandIntent["kind"];
  operationId: string;
  digest: string;
  actorId: string;
  generation: number;
  targetId: string;
  version: number;
  at: string;
}
export function decodeAdministrativeEvidence(row: Row, at: Row): Evidence {
  const parsed = parse(row, at, "gym-admin-evidence-v1"),
    e = parsed.data as Evidence;
  try {
    exact(e, [
      "kind",
      "operationId",
      "digest",
      "actorId",
      "generation",
      "targetId",
      "version",
      "at",
    ]);
    id(e.actorId);
    id(e.targetId);
    id(e.operationId);
    whole(e.generation, 1);
    whole(e.version, 1);
    utc(e.at);
    demand(
      parsed.version === 1 &&
        typeof e.digest === "string" &&
        /^[a-f0-9]{64}$/.test(e.digest) &&
        Object.hasOwn(administrativeCapabilities, e.kind),
    );
    return e;
  } catch {
    throw new GymStorageError("INVALID_RECORD");
  }
}
