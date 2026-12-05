import type {
  Student,
  StudentStatus,
  ClassSchedule,
  ClassOccurrence,
  CoachAssignment,
} from "./models.js";
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}
export interface PageRequest {
  readonly limit: number;
  readonly cursor?: string;
}
/** Every operation is tenant scoped. Implementations must validate opaque cursors and runtime rows. */
export interface StudentRepository {
  get(gymId: string, id: string): Promise<Student | null>;
  getByApplicationUser(
    gymId: string,
    applicationUserId: string,
  ): Promise<Student | null>;
  listByGym(
    gymId: string,
    page: PageRequest,
    status?: StudentStatus,
  ): Promise<Page<Student>>;
  /** Atomic unique student ID and optional user-link, not a read-then-put check. */
  createUnique(student: Student): Promise<Student>;
  replace(student: Student, expectedVersion: number): Promise<Student>;
}
export interface ClassScheduleRepository {
  get(gymId: string, id: string): Promise<ClassSchedule | null>;
  listByGym(
    gymId: string,
    page: PageRequest,
    weekday?: number,
  ): Promise<Page<ClassSchedule>>;
  createUnique(schedule: ClassSchedule): Promise<ClassSchedule>;
  replace(
    schedule: ClassSchedule,
    expectedVersion: number,
  ): Promise<ClassSchedule>;
}
export interface OccurrenceWriteCondition {
  readonly expectedVersion: number;
  readonly expectedStatus: ClassOccurrence["status"];
  readonly expectedAllocatedCount: number;
  readonly expectedStartsAt: string;
}
export interface ClassOccurrenceRepository {
  get(gymId: string, id: string): Promise<ClassOccurrence | null>;
  listByDate(
    gymId: string,
    localDate: string,
    page: PageRequest,
  ): Promise<Page<ClassOccurrence>>;
  listByCoach(
    gymId: string,
    coachUserId: string,
    localDate: string,
    page: PageRequest,
  ): Promise<Page<ClassOccurrence>>;
  listAvailableByDate(
    gymId: string,
    localDate: string,
    page: PageRequest,
  ): Promise<Page<ClassOccurrence>>;
  /** Stable schedule/date ID and serialized coach/gym conflict checks required in persistence. */
  createUnique(occurrence: ClassOccurrence): Promise<ClassOccurrence>;
  replace(
    occurrence: ClassOccurrence,
    condition: OccurrenceWriteCondition,
  ): Promise<ClassOccurrence>;
}
export interface CoachAssignmentRepository {
  listByCoach(
    gymId: string,
    coachUserId: string,
    page: PageRequest,
  ): Promise<Page<CoachAssignment>>;
  get(gymId: string, id: string): Promise<CoachAssignment | null>;
  listByTarget(
    gymId: string,
    kind: CoachAssignment["targetKind"],
    targetId: string,
    page: PageRequest,
  ): Promise<Page<CoachAssignment>>;
  listEffective(
    gymId: string,
    coachUserId: string,
    atUtc: string,
    page: PageRequest,
  ): Promise<Page<CoachAssignment>>;
  createUnique(assignment: CoachAssignment): Promise<CoachAssignment>;
  replace(
    assignment: CoachAssignment,
    expectedVersion: number,
  ): Promise<CoachAssignment>;
}
