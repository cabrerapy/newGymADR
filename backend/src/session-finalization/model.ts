import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import type { ApplicationUser, AuthenticatedIdentity } from '../contracts/identity.js';
import { getRoleCapabilityDefinition } from '../authorization/role-capabilities.js';
import { syntheticId } from '../session/session-item.js';
import { syntheticRef, operationRef, version } from '../oidc-local/transaction.js';
import { exactObject } from '../transport/transport-error.js';
import { tokenBytes } from '../transport/local-proof.js';

const codes = ['INVALID_INPUT', 'INVALID_RECORD', 'REJECTED', 'CONFLICT', 'UNCERTAIN',
  'STORAGE_UNAVAILABLE', 'CRYPTO_FAILURE', 'LOCAL_CONFIGURATION'] as const;
export class FinalizationError extends Error {
  readonly code: typeof codes[number];
  constructor(code: typeof codes[number]) {
    super('La finalización sintética local no pudo completarse.');
    this.name = 'FinalizationError'; this.code = codes.includes(code) ? code : 'REJECTED';
  }
}
export interface SyntheticEpochAuthority {
  readonly scope: 'local-synthetic';
  current(): Promise<string>;
}
export interface SyntheticIdentityAssertion {
  readonly scope: 'synthetic-test-only';
  readonly ref: string;
  readonly attemptVersion: number;
  readonly issuer: string;
  readonly clientId: string;
  readonly subject: string;
  readonly applicationUserId: string;
  readonly gymId: string;
  readonly nonce: string;
}
/** Only test composition supplies an implementation. No JWT or fake-login provider in application code. */
export interface SyntheticIdentityPort {
  readonly scope: 'local-synthetic';
  resolve(context: { readonly ref: string; readonly attemptVersion: number;
    readonly issuer: string; readonly clientId: string }): Promise<SyntheticIdentityAssertion>;
}
export interface UserAuthority { readonly epoch: string; readonly version: number; readonly user: ApplicationUser }
export interface FinalizationFence {
  readonly epoch: string; readonly ref: string; readonly operationId: string;
  readonly status: 'pending' | 'finalized' | 'abandoned'; readonly version: 1 | 2;
  readonly storageId?: string;
}
export interface SessionBinding {
  readonly epoch: string; readonly ref: string; readonly operationId: string; readonly storageId: string;
  readonly applicationUserId: string; readonly subject: string; readonly gymId: string;
  readonly authorityVersion: number; readonly createdAt: number; readonly absoluteExpiresAt: number;
}
export type JKind = 'USER' | 'FENCE' | 'BINDING';
export type JData = UserAuthority | FinalizationFence | SessionBinding;
export function epoch(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^synthetic-epoch-[a-z0-9-]{1,60}$/.test(value)) throw new FinalizationError('INVALID_INPUT');
}
export function storageId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^synthetic-sid-v1-k[0-9]{4}-[0-9a-f]{64}$/.test(value)) throw new FinalizationError('INVALID_INPUT');
}
export function userKey(id: string, gym: string): string { syntheticId(id); syntheticId(gym); return `${id}#${gym}`; }
export function jKey(kind: JKind, id: string): Record<string, AttributeValue> {
  if (kind === 'FENCE') syntheticRef(id);
  else if (kind === 'BINDING') storageId(id);
  else if (kind === 'USER') { const parts = id.split('#'); if (parts.length !== 2) throw new FinalizationError('INVALID_INPUT'); userKey(parts[0]!, parts[1]!); }
  else throw new FinalizationError('INVALID_INPUT');
  return { PK: { S: `J_${kind}#${id}` }, SK: { S: 'META' } };
}
export function validateUser(user: ApplicationUser): void {
  exactObject(user, ['id', 'cognitoSub', 'status', 'roles', 'effectiveRole', 'gymId']);
  for (const id of [user.id, user.cognitoSub, user.gymId]) syntheticId(id);
  if (!['active', 'inactive', 'suspended'].includes(user.status) || !Array.isArray(user.roles) ||
      !user.roles.length || user.roles.length > 4 || new Set(user.roles).size !== user.roles.length ||
      !user.roles.every(r => !!getRoleCapabilityDefinition(r)) || !user.roles.includes(user.effectiveRole)) throw new FinalizationError('INVALID_RECORD');
}
export function identityFrom(user: ApplicationUser): AuthenticatedIdentity {
  validateUser(user);
  if (user.status !== 'active') throw new FinalizationError('REJECTED');
  const policy = getRoleCapabilityDefinition(user.effectiveRole)!;
  return { applicationUserId: user.id, cognitoSub: user.cognitoSub, gymId: user.gymId, roles: [...user.roles],
    capabilities: policy.capabilities.map(name => ({ name, scope: policy.scopes[name]! })) };
}
export function validateAssertion(a: SyntheticIdentityAssertion): void {
  try {
    exactObject(a, ['scope', 'ref', 'attemptVersion', 'issuer', 'clientId', 'subject', 'applicationUserId', 'gymId', 'nonce']);
    if (a.scope !== 'synthetic-test-only' || a.issuer !== 'https://issuer.invalid/pool' || !/^synthetic-[a-z0-9-]{1,80}$/.test(a.clientId)) throw new Error();
    syntheticRef(a.ref); version(a.attemptVersion);
    for (const id of [a.subject, a.applicationUserId, a.gymId]) syntheticId(id);
    tokenBytes(a.nonce).fill(0);
  } catch { throw new FinalizationError('REJECTED'); }
}
function validate(kind: JKind, id: string, data: JData): void {
  epoch(data.epoch);
  if (kind === 'USER') {
    const d = data as UserAuthority;
    exactObject(d, ['epoch', 'version', 'user']); version(d.version); validateUser(d.user);
    if (userKey(d.user.id, d.user.gymId) !== id) throw new Error();
  } else if (kind === 'FENCE') {
    const d = data as FinalizationFence;
    exactObject(d, ['epoch', 'ref', 'operationId', 'status', 'version', ...(d.status === 'finalized' ? ['storageId'] : [])]);
    operationRef(d.operationId); syntheticRef(d.ref);
    if (d.ref !== id || !['pending', 'finalized', 'abandoned'].includes(d.status) || d.version !== (d.status === 'pending' ? 1 : 2)) throw new Error();
    if (d.status === 'finalized') storageId(d.storageId);
  } else {
    const d = data as SessionBinding;
    exactObject(d, ['epoch', 'ref', 'operationId', 'storageId', 'applicationUserId', 'subject', 'gymId',
      'authorityVersion', 'createdAt', 'absoluteExpiresAt']);
    syntheticRef(d.ref); operationRef(d.operationId); storageId(d.storageId); version(d.authorityVersion);
    for (const v of [d.applicationUserId, d.subject, d.gymId]) syntheticId(v);
    if (d.storageId !== id || !Number.isSafeInteger(d.createdAt) || d.createdAt < 0 ||
        !Number.isSafeInteger(d.absoluteExpiresAt) || d.absoluteExpiresAt <= d.createdAt) throw new Error();
  }
}
/** New versioned entities, no schema change to sessions or preauth. Fence deliberately has no TTL. */
export function encodeJ(kind: JKind, id: string, data: JData): Record<string, AttributeValue> {
  try {
    validate(kind, id, data);
    return { ...jKey(kind, id), entity: { S: `J_${kind}_LOCAL_V1` },
      payload: { S: JSON.stringify({ schemaVersion: 1, scope: 'local-synthetic', data }) } };
  } catch { throw new FinalizationError('INVALID_RECORD'); }
}
export function decodeJ<T extends JData>(kind: JKind, id: string, item: Record<string, AttributeValue>): T {
  try {
    if (typeof item.payload?.S !== 'string' || item.payload.S.length > 4096) throw new Error();
    const p = JSON.parse(item.payload.S);
    exactObject(p, ['schemaVersion', 'scope', 'data']);
    if (p.schemaVersion !== 1 || p.scope !== 'local-synthetic') throw new Error();
    const expected = encodeJ(kind, id, p.data as JData);
    if (Object.keys(item).length !== Object.keys(expected).length || Object.entries(expected).some(([k, v]) =>
      !item[k] || Object.keys(item[k]!).length !== 1 || item[k]!.S !== v.S)) throw new Error();
    return p.data as T;
  } catch { throw new FinalizationError('INVALID_RECORD'); }
}
