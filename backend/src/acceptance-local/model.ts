import { createHash } from 'node:crypto';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { exactObject } from '../transport/transport-error.js';
import {
  reference,
  requireSecurity,
  OperationalSecurityError,
  integer,
} from '../operational-security/epoch.js';
export type Row = Record<string, AttributeValue>;
export const kinds = ['user', 'family', 'session', 'attempt'] as const;
export type Kind = (typeof kinds)[number];
const refs = {
  user: 'userRef',
  family: 'familyRef',
  session: 'sessionRef',
  attempt: 'attemptRef',
} as const;
const versions = {
  user: 'userVersion',
  family: 'familyVersion',
  session: 'sessionAuthorityVersion',
  attempt: 'attemptVersion',
} as const;
export interface AcceptanceInput {
  readonly scope: 'synthetic-acceptance';
  readonly namespace: string;
  readonly userRef: string;
  readonly familyRef: string;
  readonly sessionRef: string;
  readonly attemptRef: string;
  readonly gymRef: string;
  readonly generation: number;
  readonly controlRevision: number;
  readonly userVersion: number;
  readonly familyVersion: number;
  readonly sessionAuthorityVersion: number;
  readonly attemptVersion: number;
  readonly sessionVersion: number;
  readonly operationId: string;
}
const fields = [
  'scope',
  'namespace',
  'userRef',
  'familyRef',
  'sessionRef',
  'attemptRef',
  'gymRef',
  'generation',
  'controlRevision',
  'userVersion',
  'familyVersion',
  'sessionAuthorityVersion',
  'attemptVersion',
  'sessionVersion',
  'operationId',
];
export function input(value: AcceptanceInput): AcceptanceInput {
  try {
    exactObject(value, fields);
    requireSecurity(value.scope === 'synthetic-acceptance');
    reference(value.namespace);
    for (const k of ['userRef', 'familyRef', 'sessionRef', 'attemptRef', 'gymRef'] as const) {
      reference(value[k]);
      requireSecurity(value[k].startsWith(value.namespace + '-'));
    }
    reference(value.operationId);
    for (const k of [
      'generation',
      'controlRevision',
      'userVersion',
      'familyVersion',
      'sessionAuthorityVersion',
      'attemptVersion',
      'sessionVersion',
    ] as const) {
      integer(value[k]);
      requireSecurity(value[k] > 0 && value[k] < Number.MAX_SAFE_INTEGER);
    }
    return Object.freeze(
      Object.fromEntries(
        fields.map((k) => [k, value[k as keyof AcceptanceInput]]),
      ) as unknown as AcceptanceInput,
    );
  } catch {
    throw new OperationalSecurityError('INVALID_INPUT');
  }
}
export function pKey(ns: string, sk: string): Row {
  reference(ns);
  return { PK: { S: `P#${ns}` }, SK: { S: sk } };
}
export function guardKey(c: AcceptanceInput, kind: Kind): Row {
  return pKey(c.namespace, `GUARD#${kind}#${c[refs[kind]]}`);
}
export function resultKey(c: AcceptanceInput): Row {
  return { PK: { S: `P_ACCEPT#${c.namespace}` }, SK: { S: `OP#${c.operationId}` } };
}
export function opKey(c: AcceptanceInput): Row {
  return pKey(c.namespace, `ACCEPT#${c.operationId}`);
}
export interface Guard {
  readonly kind: Kind;
  readonly ref: string;
  readonly userRef: string;
  readonly familyRef: string;
  readonly sessionRef: string;
  readonly gymRef: string;
  readonly generation: number;
  readonly version: number;
  readonly status: 'active' | 'revoked' | 'superseded' | 'consumed';
  readonly expiresAt: number;
  readonly operationId: string;
}
export function guard(c: AcceptanceInput, kind: Kind, expiresAt: number): Guard {
  return {
    kind,
    ref: c[refs[kind]],
    userRef: c.userRef,
    familyRef: kind === 'user' ? 'synthetic-none' : c.familyRef,
    sessionRef: kind === 'session' || kind === 'attempt' ? c.sessionRef : 'synthetic-none',
    gymRef: c.gymRef,
    generation: c.generation,
    version: c[versions[kind]],
    status: 'active',
    expiresAt,
    operationId: 'synthetic-none',
  };
}
export function validateGuard(g: Guard): Guard {
  try {
    exactObject(g, [
      'kind',
      'ref',
      'userRef',
      'familyRef',
      'sessionRef',
      'gymRef',
      'generation',
      'version',
      'status',
      'expiresAt',
      'operationId',
    ]);
    requireSecurity(kinds.includes(g.kind));
    for (const k of ['ref', 'userRef', 'familyRef', 'sessionRef', 'gymRef', 'operationId'] as const)
      reference(g[k]);
    for (const n of [g.generation, g.version, g.expiresAt]) {
      integer(n);
      requireSecurity(n > 0 && n < Number.MAX_SAFE_INTEGER);
    }
    requireSecurity(['active', 'revoked', 'superseded', 'consumed'].includes(g.status));
    requireSecurity(
      g.status === 'active'
        ? g.operationId === 'synthetic-none'
        : g.operationId !== 'synthetic-none',
    );
    requireSecurity(g.status !== 'consumed' || g.kind === 'attempt');
    requireSecurity(g.status !== 'superseded' || g.kind === 'attempt');
    return { ...g };
  } catch {
    throw new OperationalSecurityError('DENIED');
  }
}
export function row(key: Row, entity: string, data: unknown): Row {
  return { ...key, entity: { S: entity }, payload: { S: JSON.stringify(data) } };
}
export function parse(rowValue: Row | undefined, key: Row, entity: string): unknown {
  try {
    requireSecurity(
      rowValue &&
        Object.keys(rowValue).length === 4 &&
        JSON.stringify(rowValue.PK) === JSON.stringify(key.PK) &&
        JSON.stringify(rowValue.SK) === JSON.stringify(key.SK) &&
        JSON.stringify(rowValue.entity) === JSON.stringify({ S: entity }) &&
        Object.keys(rowValue.payload ?? {}).length === 1 &&
        typeof rowValue.payload?.S === 'string' &&
        rowValue.payload.S.length < 10000,
    );
    return JSON.parse(rowValue.payload.S);
  } catch {
    throw new OperationalSecurityError('DENIED');
  }
}
export function guardRow(c: AcceptanceInput, g: Guard): Row {
  return row(guardKey(c, g.kind), 'p-guard-v1', validateGuard(g));
}
export function decodeGuard(c: AcceptanceInput, kind: Kind, item: Row | undefined): Guard {
  const g = validateGuard(parse(item, guardKey(c, kind), 'p-guard-v1') as Guard);
  requireSecurity(g.kind === kind && g.ref === c[refs[kind]]);
  requireSecurity(JSON.stringify(guardRow(c, g).payload) === JSON.stringify(item!.payload));
  return g;
}
export function digest(c: AcceptanceInput): string {
  return createHash('sha256')
    .update(JSON.stringify(input(c)))
    .digest('hex');
}
export function receipt(c: AcceptanceInput, outcome: 'accepted' | 'closed'): Row {
  return row(opKey(c), 'p-operation-v1', { context: input(c), digest: digest(c), outcome });
}
export function result(c: AcceptanceInput): Row {
  return row(resultKey(c), 'p-result-v1', {
    scope: 'local-synthetic',
    digest: digest(c),
    outcome: 'accepted',
  });
}
export function equalRow(a: Row | undefined, b: Row) {
  return (
    !!a &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(b).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))
  );
}
