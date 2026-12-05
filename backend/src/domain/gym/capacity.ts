import { demand, whole, exact } from './validation.js';
import type { DomainPolicy, ClassOccurrence } from './models.js';
import { utc } from './time.js';
export function validatePolicy(p: DomainPolicy) {
  exact(p, ['maxCapacity', 'maxDurationMinutes', 'maxGenerationDays', 'conflictScope']);
  whole(p.maxCapacity, 1);
  whole(p.maxDurationMinutes, 1, 1440);
  whole(p.maxGenerationDays, 1, 3660);
  demand(['coach', 'gym'].includes(p.conflictScope));
}
export function validateCapacity(limit: number, allocated: number, p: DomainPolicy) {
  validatePolicy(p);
  whole(limit, 1, p.maxCapacity);
  whole(allocated, 0);
  demand(allocated <= limit, 'CAPACITY');
}
/** Eligibility only: never increments a counter or creates a reservation. */
export function canAllocate(
  o: ClassOccurrence,
  quantity: number,
  p: DomainPolicy,
  now: string,
): boolean {
  validateCapacity(o.capacity, o.allocatedCount, p);
  whole(quantity, 1);
  utc(now);
  return o.status === 'scheduled' && now < o.startsAt && quantity <= o.capacity - o.allocatedCount;
}
