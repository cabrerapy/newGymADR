import type { AuthorizationContext } from '../../contracts/authorization.js';
import type { PortalCapability, ApplicationUser } from '../../contracts/identity.js';
import type { LocalDate, LocalTime, UtcInstant } from './time.js';
export type DomainActor = Pick<AuthorizationContext, 'identity' | 'user'>;
export interface Entity {
  readonly id: string;
  readonly gymId: string;
  readonly version: number;
  readonly createdAt: UtcInstant;
  readonly updatedAt: UtcInstant;
}
export type StudentStatus = 'active' | 'inactive' | 'suspended' | 'archived';
export interface Student extends Entity {
  readonly givenName: string;
  readonly familyName: string;
  readonly status: StudentStatus;
  readonly joinedAt: UtcInstant;
  readonly contact?: { readonly email?: string; readonly phone?: string };
  readonly applicationUserId?: string;
}
export interface DomainPolicy {
  readonly maxCapacity: number;
  readonly maxDurationMinutes: number;
  readonly maxGenerationDays: number;
  readonly conflictScope: 'coach' | 'gym';
}
export type ScheduleStatus = 'draft' | 'active' | 'paused' | 'archived';
export interface ClassSchedule extends Entity {
  readonly title: string;
  readonly weekday: number;
  readonly startTime: LocalTime;
  readonly durationMinutes: number;
  readonly capacity: number;
  readonly status: ScheduleStatus;
  readonly coachUserId: string;
  readonly validFrom: LocalDate;
  readonly validUntil?: LocalDate;
  readonly timeZone: 'America/Asuncion';
}
export interface ClassOccurrence extends Entity {
  readonly title: string;
  readonly localDate: LocalDate;
  readonly startsAt: UtcInstant;
  readonly endsAt: UtcInstant;
  readonly capacity: number;
  readonly allocatedCount: number;
  readonly coachUserId: string;
  readonly status: 'scheduled' | 'cancelled' | 'completed';
  readonly timeZone: 'America/Asuncion';
  readonly scheduleId?: string;
  readonly scheduleVersion?: number;
}
export interface CoachAssignment extends Entity {
  readonly coachUserId: string;
  readonly targetKind: 'schedule' | 'occurrence';
  readonly targetId: string;
  readonly validFrom: UtcInstant;
  readonly validUntil?: UtcInstant;
  readonly status: 'active' | 'revoked';
}
export interface StudentRegistration {
  readonly id: string;
  readonly gymId: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly contact?: Student['contact'];
  readonly applicationUserId?: string;
}
export interface StudentDuplicates {
  readonly byId: Student | null;
  readonly byUser: Student | null;
}
export interface ScheduleDraft {
  readonly id: string;
  readonly gymId: string;
  readonly title: string;
  readonly weekday: number;
  readonly startTime: LocalTime;
  readonly durationMinutes: number;
  readonly capacity: number;
  readonly coachUserId: string;
  readonly validFrom: LocalDate;
  readonly validUntil?: LocalDate;
  readonly timeZone: 'America/Asuncion';
}
export interface OccurrenceDraft {
  readonly id: string;
  readonly gymId: string;
  readonly title: string;
  readonly localDate: LocalDate;
  readonly startTime: LocalTime;
  readonly durationMinutes: number;
  readonly capacity: number;
  readonly coachUserId: string;
}
export type OccurrenceChanges = Partial<
  Pick<OccurrenceDraft, 'localDate' | 'startTime' | 'durationMinutes' | 'capacity' | 'coachUserId'>
>;
export interface AssignmentDraft {
  readonly id: string;
  readonly gymId: string;
  readonly coachUserId: string;
  readonly targetKind: 'schedule' | 'occurrence';
  readonly targetId: string;
  readonly validFrom: UtcInstant;
  readonly validUntil?: UtcInstant;
}
export type DomainCapability = Extract<
  PortalCapability,
  'students:create' | 'students:update' | 'classes:manage' | 'schedules:manage' | 'coaches:manage'
>;
export type CoachUser = ApplicationUser;
