import { exactObject, LocalTransportError } from './transport-error.js';

export const MUTABLE_METHODS = Object.freeze(['POST', 'PUT', 'PATCH', 'DELETE'] as const);
const corsMethods: readonly string[] = ['GET', 'HEAD', ...MUTABLE_METHODS];

export function canonicalHttpsOrigin(value: unknown): string {
  try {
    if (typeof value !== 'string' || value.length > 512 || /[\s*,]/.test(value)) throw new Error();
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.origin !== value) throw new Error();
    return value;
  } catch { throw new LocalTransportError('INVALID_CONFIGURATION'); }
}

export function exactHttpsUri(value: unknown): string {
  try {
    if (typeof value !== 'string' || value.length > 2048 || /[\s*]/.test(value)) throw new Error();
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || parsed.href !== value) throw new Error();
    return value;
  } catch { throw new LocalTransportError('INVALID_CONFIGURATION'); }
}

/** Trusted configuration supplied by a future composition root; no default host or environment loader. */
export class OriginPolicy {
  readonly publicOrigin: string;
  readonly crossOrigins: readonly string[];
  constructor(input: { readonly publicOrigin: string; readonly crossOrigins?: readonly string[];
    readonly allowCrossOriginCredentials?: boolean }) {
    try {
      this.publicOrigin = canonicalHttpsOrigin(input.publicOrigin);
      const extra = input.crossOrigins ?? [];
      if (!Array.isArray(extra) || extra.length > 8 || (extra.length > 0 && input.allowCrossOriginCredentials !== true)) throw new Error();
      const allowed = extra.map(canonicalHttpsOrigin);
      if (new Set([this.publicOrigin, ...allowed]).size !== allowed.length + 1) throw new Error();
      this.crossOrigins = Object.freeze([...allowed]);
      Object.freeze(this);
    } catch { throw new LocalTransportError('INVALID_CONFIGURATION'); }
  }

  accepts(origin: unknown): boolean {
    try {
      const value = canonicalHttpsOrigin(origin);
      return value === this.publicOrigin || this.crossOrigins.includes(value);
    } catch { return false; }
  }
}

export type OriginRequestKind = 'mutation' | 'read' | 'oidc-callback';
export function validateOrigin(policy: OriginPolicy, origin: unknown, kind: OriginRequestKind, method: unknown): boolean {
  if (!(policy instanceof OriginPolicy)) return false;
  if (kind === 'mutation') return typeof method === 'string' &&
    (MUTABLE_METHODS as readonly string[]).includes(method) && policy.accepts(origin);
  if (kind === 'read') return (method === 'GET' || method === 'HEAD') && (origin === undefined || policy.accepts(origin));
  // OIDC correlation is still mandatory elsewhere; missing Origin is not authentication.
  if (kind === 'oidc-callback') return method === 'GET' && (origin === undefined || policy.accepts(origin));
  return false;
}

function buildCorsHeaders(policy: OriginPolicy, origin: unknown, preflight?: {
  readonly requestedMethod: unknown; readonly requestedHeaders?: unknown;
}): Readonly<Record<string, string>> {
  if (!(policy instanceof OriginPolicy) || !policy.accepts(origin)) throw new LocalTransportError('ORIGIN_DENIED');
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (origin !== policy.publicOrigin) {
    headers['Access-Control-Allow-Origin'] = origin as string;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  if (preflight) {
    if (typeof preflight.requestedMethod !== 'string' || !corsMethods.includes(preflight.requestedMethod)) {
      throw new LocalTransportError('INVALID_REQUEST');
    }
    const raw = preflight.requestedHeaders ?? '';
    if (typeof raw !== 'string' || raw.length > 256 || /[^\x20-\x7e]/.test(raw)) throw new LocalTransportError('INVALID_REQUEST');
    const names = raw === '' ? [] : raw.split(',').map((name) => name.trim().toLowerCase());
    if (new Set(names).size !== names.length || names.some((name) => !['content-type', 'x-csrf-token', 'accept'].includes(name))) {
      throw new LocalTransportError('INVALID_REQUEST');
    }
    headers.Vary = 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers';
    if (origin !== policy.publicOrigin) {
      headers['Access-Control-Allow-Methods'] = preflight.requestedMethod;
      if (names.length) headers['Access-Control-Allow-Headers'] = names.join(', ');
    }
  }
  return Object.freeze(headers);
}

export function corsHeaders(policy: OriginPolicy, origin: unknown, preflight?: {
  readonly requestedMethod: unknown; readonly requestedHeaders?: unknown;
}): Readonly<Record<string, string>> {
  try {
    if (preflight !== undefined) {
      exactObject(preflight, ['requestedMethod',
        ...(Object.prototype.hasOwnProperty.call(preflight, 'requestedHeaders') ? ['requestedHeaders'] : [])]);
    }
    return buildCorsHeaders(policy, origin, preflight);
  } catch (error) {
    const code = error instanceof LocalTransportError ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    throw new LocalTransportError(code === 'ORIGIN_DENIED' ? 'ORIGIN_DENIED' : 'INVALID_REQUEST');
  }
}

export const PRIVATE_NO_STORE_HEADERS = Object.freeze({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
