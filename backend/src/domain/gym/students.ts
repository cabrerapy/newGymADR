import { demand, id, exact, label, whole } from "./validation.js";
import { utc, metadata } from "./time.js";
import { requireAdmin } from "./access.js";
import type {
  Student,
  StudentRegistration,
  StudentDuplicates,
  StudentStatus,
  DomainActor,
} from "./models.js";
import type { ApplicationUser } from "../../contracts/identity.js";
function contact(value: Student["contact"]): Student["contact"] {
  if (value === undefined) return undefined;
  exact(value, [], ["email", "phone"]);
  demand(Object.keys(value).length > 0);
  let email: string | undefined, phone: string | undefined;
  if (value.email !== undefined) {
    demand(
      typeof value.email === "string" &&
        value.email.length <= 254 &&
        !/[\u0000-\u001f\u007f]/.test(value.email) &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email),
    );
    email = value.email;
  }
  if (value.phone !== undefined) {
    demand(
      typeof value.phone === "string" &&
        /^\+[1-9][0-9]{7,14}$/.test(value.phone),
    );
    phone = value.phone;
  }
  return Object.freeze({
    ...(email === undefined ? {} : { email }),
    ...(phone === undefined ? {} : { phone }),
  });
}
export function validateStudent(s: Student): void {
  exact(
    s,
    [
      "id",
      "gymId",
      "givenName",
      "familyName",
      "status",
      "joinedAt",
      "createdAt",
      "updatedAt",
      "version",
    ],
    ["contact", "applicationUserId"],
  );
  id(s.id);
  id(s.gymId);
  label(s.givenName);
  label(s.familyName);
  utc(s.joinedAt);
  metadata(s.createdAt, s.updatedAt, s.version);
  demand(
    s.joinedAt >= s.createdAt && s.joinedAt <= s.updatedAt,
    "INVALID_DATE",
  );
  demand(["active", "inactive", "suspended", "archived"].includes(s.status));
  if (s.applicationUserId !== undefined) id(s.applicationUserId);
  contact(s.contact);
}
export function registerStudent(
  value: StudentRegistration,
  actor: DomainActor,
  now: string,
  duplicates: StudentDuplicates,
  linkedUser: ApplicationUser | null = null,
): Student {
  exact(
    value,
    ["id", "gymId", "givenName", "familyName"],
    ["contact", "applicationUserId"],
  );
  id(value.id);
  id(value.gymId);
  utc(now);
  requireAdmin(actor, value.gymId, "students:create");
  exact(duplicates, ["byId", "byUser"]);
  for (const existing of [duplicates.byId, duplicates.byUser])
    if (existing) {
      validateStudent(existing);
      demand(existing.gymId === value.gymId, "GYM_MISMATCH");
    }
  demand(!duplicates.byId, "DUPLICATE");
  demand(!duplicates.byUser, "DUPLICATE");
  if (value.applicationUserId !== undefined) {
    id(value.applicationUserId);
    demand(
      linkedUser &&
        linkedUser.id === value.applicationUserId &&
        linkedUser.gymId === value.gymId &&
        linkedUser.status === "active" &&
        linkedUser.effectiveRole === "STUDENT" &&
        linkedUser.roles.includes("STUDENT"),
      "FORBIDDEN",
    );
  } else demand(linkedUser === null);
  const details = contact(value.contact);
  const student: Student = {
    id: value.id,
    gymId: value.gymId,
    givenName: label(value.givenName),
    familyName: label(value.familyName),
    status: "active",
    joinedAt: now,
    createdAt: now,
    updatedAt: now,
    version: 1,
    ...(details ? { contact: details } : {}),
    ...(value.applicationUserId
      ? { applicationUserId: value.applicationUserId }
      : {}),
  };
  validateStudent(student);
  return Object.freeze(student);
}
const transitions: Record<StudentStatus, readonly StudentStatus[]> = {
  active: ["inactive", "suspended", "archived"],
  inactive: ["active", "archived"],
  suspended: ["active", "inactive", "archived"],
  archived: [],
};
/** Only existing profile fields; identity, link and lifecycle metadata are immutable. */
export type StudentProfileChanges = Partial<
  Pick<Student, "givenName" | "familyName" | "contact">
>;
export function reviseStudent(
  s: Student,
  changes: StudentProfileChanges,
  expectedVersion: number,
  actor: DomainActor,
  now: string,
): Student {
  validateStudent(s);
  requireAdmin(actor, s.gymId, "students:update");
  exact(changes, [], ["givenName", "familyName", "contact"]);
  demand(Object.keys(changes).length > 0);
  whole(expectedVersion, 1);
  demand(s.version === expectedVersion, "VERSION_CONFLICT");
  utc(now);
  demand(now >= s.updatedAt, "INVALID_DATE");
  demand(s.status !== "archived", "INVALID_STATE");
  for (const k of Object.keys(changes))
    demand(changes[k as keyof StudentProfileChanges] !== undefined);
  const next = {
    ...s,
    ...changes,
    givenName: label(changes.givenName ?? s.givenName),
    familyName: label(changes.familyName ?? s.familyName),
    version: s.version + 1,
    updatedAt: now,
    ...((changes.contact ?? s.contact)
      ? { contact: contact(changes.contact ?? s.contact) }
      : {}),
  };
  demand(
    next.givenName !== s.givenName ||
      next.familyName !== s.familyName ||
      next.contact?.email !== s.contact?.email ||
      next.contact?.phone !== s.contact?.phone,
    "INVALID_STATE",
  );
  validateStudent(next);
  return Object.freeze(next);
}
export function changeStudentStatus(
  s: Student,
  next: StudentStatus,
  expectedVersion: number,
  actor: DomainActor,
  now: string,
): Student {
  validateStudent(s);
  requireAdmin(actor, s.gymId, "students:update");
  utc(now);
  whole(expectedVersion, 1);
  demand(expectedVersion === s.version, "VERSION_CONFLICT");
  demand(now >= s.updatedAt, "INVALID_DATE");
  demand(transitions[s.status].includes(next), "INVALID_STATE");
  const result = {
    ...s,
    status: next,
    updatedAt: now,
    version: s.version + 1,
    ...(s.contact ? { contact: Object.freeze({ ...s.contact }) } : {}),
  };
  validateStudent(result);
  return Object.freeze(result);
}
