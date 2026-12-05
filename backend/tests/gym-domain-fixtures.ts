import type {
  DomainActor,
  DomainPolicy,
  ScheduleDraft,
  AssignmentDraft,
  OccurrenceDraft,
} from '../src/domain/gym/models.js';
import type {
  PortalRole,
  ApplicationUser,
  AuthenticatedIdentity,
} from '../src/contracts/identity.js';
import { getRoleCapabilityDefinition } from '../src/authorization/role-capabilities.js';
import {
  createSchedule,
  changeScheduleStatus,
  generateOccurrence,
} from '../src/domain/gym/classes.js';
import { assignCoach } from '../src/domain/gym/assignments.js';
export const gym = 'synthetic-gym',
  now = '2026-01-01T00:00:00.000Z';
export const policy: DomainPolicy = {
  maxCapacity: 30,
  maxDurationMinutes: 180,
  maxGenerationDays: 31,
  conflictScope: 'coach',
};
/** Fixtures only: no login, JWT, identity provider or server path. */
export function actor(
  role: PortalRole,
  gymId = gym,
  userId = `synthetic-${role.toLowerCase()}`,
): DomainActor {
  const definition = getRoleCapabilityDefinition(role)!;
  const user: ApplicationUser = {
    id: userId,
    cognitoSub: `${userId}-sub`,
    gymId,
    status: 'active',
    roles: [role],
    effectiveRole: role,
  };
  const identity: AuthenticatedIdentity = {
    applicationUserId: user.id,
    cognitoSub: user.cognitoSub,
    gymId,
    roles: [role],
    capabilities: definition.capabilities.map((name) => ({
      name,
      scope: definition.scopes[name]!,
    })),
  };
  return { user, identity };
}
export const admin = actor('ADMIN'),
  coach = actor('COACH');
export const scheduleDraft: ScheduleDraft = {
  id: 'synthetic-schedule',
  gymId: gym,
  title: 'Clase sintética',
  weekday: 1,
  startTime: '08:00',
  durationMinutes: 60,
  capacity: 10,
  coachUserId: coach.user!.id,
  validFrom: '2026-01-01',
  validUntil: '2026-12-31',
  timeZone: 'America/Asuncion',
};
export function assignmentDraft(
  kind: 'schedule' | 'occurrence' = 'schedule',
  id = kind === 'schedule' ? scheduleDraft.id : 'synthetic-occurrence',
  coachId = coach.user!.id,
): AssignmentDraft {
  return {
    id: `synthetic-assignment-${kind}`,
    gymId: gym,
    coachUserId: coachId,
    targetKind: kind,
    targetId: id,
    validFrom: now,
    validUntil: '2027-01-01T00:00:00.000Z',
  };
}
export function fixture() {
  const assignment = assignCoach(
    assignmentDraft(),
    coach.user!,
    { id: scheduleDraft.id, gymId: gym, kind: 'schedule' },
    admin,
    now,
  );
  const draft = createSchedule(scheduleDraft, admin, policy, now);
  const schedule = changeScheduleStatus(draft, 'active', 1, admin, policy, now, assignment);
  const occurrence = generateOccurrence(schedule, '2026-01-05', assignment, policy, now, []);
  return { assignment, draft, schedule, occurrence };
}
export const occurrenceDraft: OccurrenceDraft = {
  id: 'synthetic-occurrence',
  gymId: gym,
  title: 'Clase sintética manual',
  localDate: '2026-01-05',
  startTime: '10:00',
  durationMinutes: 60,
  capacity: 10,
  coachUserId: coach.user!.id,
};
