import type {
  DomainActor,
  DomainPolicy,
  Student,
  StudentRegistration,
  StudentStatus,
  ClassSchedule,
  ScheduleDraft,
  CoachAssignment,
} from "../../domain/gym/models.js";
import type { StudentProfileChanges } from "../../domain/gym/students.js";
import type {
  StudentRepository,
  ClassScheduleRepository,
  CoachAssignmentRepository,
  PageRequest,
  Page,
} from "../../domain/gym/repositories.js";
export type CommandKind =
  | "student.create"
  | "student.profile"
  | "student.status"
  | "schedule.create"
  | "schedule.draft"
  | "assignment.create"
  | "assignment.extend"
  | "assignment.revoke";
export interface Command<T> {
  readonly operationId: string;
  readonly input: T;
}
export interface EntityRef {
  readonly gymId: string;
  readonly id: string;
}
export interface StudentEdit extends EntityRef {
  readonly expectedVersion: number;
  readonly changes: StudentProfileChanges;
}
export interface StudentTransition extends EntityRef {
  readonly expectedVersion: number;
  readonly status: StudentStatus;
}
export interface ScheduleEdit extends EntityRef {
  readonly expectedVersion: number;
  readonly changes: Partial<Omit<ScheduleDraft, "id" | "gymId">>;
}
export interface StudentList {
  readonly gymId: string;
  readonly page: PageRequest;
  readonly status?: StudentStatus;
}
export interface ScheduleList {
  readonly gymId: string;
  readonly page: PageRequest;
  readonly weekday?: number;
}
export type StudentSummary = Pick<
  Student,
  "id" | "gymId" | "givenName" | "familyName" | "status" | "version"
>;
export type MutationResult = {
  readonly id: string;
  readonly gymId: string;
  readonly version: number;
  readonly replayed: boolean;
};
export interface Repositories {
  readonly students: StudentRepository;
  readonly schedules: ClassScheduleRepository;
  readonly assignments: CoachAssignmentRepository;
}
export interface AssignmentResource {
  readonly id: string;
  readonly gymId: string;
  readonly kind: "schedule" | "occurrence";
  readonly status: string;
  readonly coachUserId: string;
}
export interface CommandIntent {
  readonly kind: CommandKind;
  readonly operationId: string;
  readonly gymId: string;
  readonly targetId: string;
  readonly input: unknown;
}
/** Must execute evidence and entity atomically or reject. No HTTP/authentication provider. */
export interface AdministrativePersistence extends Repositories {
  readAssignmentResource(
    gymId: string,
    kind: "schedule" | "occurrence",
    id: string,
  ): Promise<AssignmentResource | null>;
  execute(
    intent: CommandIntent,
    work: (
      repositories: Repositories,
    ) => Promise<Student | ClassSchedule | CoachAssignment>,
  ): Promise<MutationResult>;
}
export interface AdministrativeContext {
  readonly actor: DomainActor;
  readonly gymId: string;
  readonly policy: DomainPolicy;
  readonly now: () => string;
}
export type StudentCreation = Omit<StudentRegistration, "applicationUserId">;
export type { Page, ClassSchedule, ScheduleDraft };
