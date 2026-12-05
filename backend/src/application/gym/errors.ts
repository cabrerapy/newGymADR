import { GymDomainError } from "../../domain/gym/validation.js";
export type ApplicationErrorCode =
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "DUPLICATE"
  | "VERSION_CONFLICT"
  | "INVALID_TRANSITION"
  | "AUTHORIZATION_REVOKED"
  | "TRANSACTION_CONFLICT"
  | "PERSISTENCE_ERROR"
  | "UNCERTAIN"
  | "IDEMPOTENCY_CONFLICT";
export class AdministrativeError extends Error {
  constructor(readonly code: ApplicationErrorCode) {
    super("La operación administrativa no pudo completarse.");
    this.name = "AdministrativeError";
  }
}
/** Structural safe storage codes avoid a dependency from application to a concrete adapter. */
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof AdministrativeError) throw e;
    if (e instanceof GymDomainError) {
      const map: Record<string, ApplicationErrorCode> = {
        FORBIDDEN: "FORBIDDEN",
        GYM_MISMATCH: "FORBIDDEN",
        NOT_FOUND: "NOT_FOUND",
        DUPLICATE: "DUPLICATE",
        VERSION_CONFLICT: "VERSION_CONFLICT",
        INVALID_STATE: "INVALID_TRANSITION",
      };
      throw new AdministrativeError(map[e.code] ?? "INVALID_INPUT");
    }
    const code = e && typeof e === "object" && "code" in e ? e.code : undefined;
    throw new AdministrativeError(
      code === "CONFLICT"
        ? "TRANSACTION_CONFLICT"
        : code === "UNCERTAIN"
          ? "UNCERTAIN"
          : code === "INVALID_CURSOR"
            ? "INVALID_INPUT"
            : "PERSISTENCE_ERROR",
    );
  }
}
