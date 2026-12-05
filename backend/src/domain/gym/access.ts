import { authorize } from '../../authorization/authorize.js';
import { demand } from './validation.js';
import type { DomainActor, DomainCapability } from './models.js';
/** Caller must supply backend-verified identity/user. Types are not authentication evidence. */
export function requireAdmin(actor: DomainActor, gymId: string, capability: DomainCapability) {
  const decision = authorize({
    ...actor,
    requiredCapability: capability,
    requiredScope: 'gym',
    resource: { gymId },
  });
  demand(decision.allowed && decision.effectiveRole === 'ADMIN', 'FORBIDDEN');
}
