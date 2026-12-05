import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { OperationalSecurityError, reference, requireSecurity, validateEpoch,
  type EpochSnapshot } from '../operational-security/epoch.js';
export function epochKey(namespace: string, operationId?: string): Record<string, AttributeValue> {
  reference(namespace); if(operationId !== undefined) reference(operationId);
  return { PK: { S: `EPOCH#${namespace}` }, SK: { S: operationId === undefined ? 'META' : `OP#${operationId}` } };
}
export function snapshot(s: EpochSnapshot): EpochSnapshot {
  try {
    requireSecurity(s && [Object.prototype, null].includes(Object.getPrototypeOf(s)) &&
      Reflect.ownKeys(s).length === 4 && ['scope','generation','revision','mode'].every(k => 'value' in (Object.getOwnPropertyDescriptor(s,k) ?? {})));
    validateEpoch(s); return Object.freeze({ scope: 'local-contract', generation: s.generation, revision: s.revision, mode: s.mode });
  } catch { throw new OperationalSecurityError('DENIED'); }
}
export function same(a: EpochSnapshot, b: EpochSnapshot) { return JSON.stringify(snapshot(a)) === JSON.stringify(snapshot(b)); }
export function encodeState(namespace: string, s: EpochSnapshot, operationId?: string) {
  if(operationId !== undefined) reference(operationId);
  return { ...epochKey(namespace), entity: { S: 'epoch-local-v1' }, payload: { S: JSON.stringify(snapshot(s)) },
    ...(operationId === undefined ? {} : { operationId: { S: operationId } }) };
}
export function decodeState(namespace: string, item: Record<string, AttributeValue> | undefined): EpochSnapshot {
  try {
    requireSecurity(item && Object.keys(item).length === (item.operationId ? 5 : 4) && item.PK?.S === epochKey(namespace).PK!.S && item.SK?.S === 'META' &&
      item.entity?.S === 'epoch-local-v1' && typeof item.payload?.S === 'string' && item.payload.S.length < 1000);
    const s = snapshot(JSON.parse(item.payload.S));
    if(s.revision === 1) requireSecurity(s.generation === 1 && s.mode === 'blocked' && !item.operationId);
    if(s.revision > 1) { requireSecurity(typeof item.operationId?.S === 'string'); reference(item.operationId.S); }
    requireSecurity(JSON.stringify(encodeState(namespace,s,item.operationId?.S)) === JSON.stringify(item) ||
      Object.keys(item).every(k => JSON.stringify(item[k]) === JSON.stringify(encodeState(namespace,s,item.operationId?.S)[k as keyof ReturnType<typeof encodeState>])));
    return s;
  } catch { throw new OperationalSecurityError('DENIED'); }
}
export function encodeReceipt(namespace: string, operationId: string, before: EpochSnapshot, after: EpochSnapshot) {
  return { ...epochKey(namespace,operationId), entity: { S: 'epoch-receipt-local-v1' },
    payload: { S: JSON.stringify({ before: snapshot(before), after: snapshot(after) }) } };
}
export function assertReceipt(namespace: string, operationId: string, before: EpochSnapshot, after: EpochSnapshot,
  item: Record<string, AttributeValue> | undefined) {
  const expected = encodeReceipt(namespace,operationId,before,after);
  requireSecurity(item && Object.keys(item).length === 4 && Object.keys(expected).every(k =>
    JSON.stringify(item[k]) === JSON.stringify(expected[k as keyof typeof expected])), 'UNCERTAIN');
}
