import type { KeyObject } from 'node:crypto';
import { integer, requireSecurity, OperationalSecurityError } from './epoch.js';
export type KeyPurpose = 'session-lookup' | 'oidc-lookup' | 'oidc-browser-slot' | 'csrf-proof' | 'oidc-proof' | 'pkce-envelope' | 'token-envelope';
export type KeyKind = 'hmac-sha256' | 'aes-256-gcm';
export interface KeyRequest { readonly purpose: KeyPurpose; readonly version: string; readonly kind: KeyKind; readonly use: 'read' | 'issue' }
export interface KeyDescriptor {
  readonly purpose: KeyPurpose; readonly version: string; readonly kind: KeyKind;
  readonly state: 'active' | 'read-only' | 'revoked'; readonly notBefore: number; readonly notAfter: number;
  readonly manifestRevision: number;
}
export interface CacheLimits { readonly maxEntries: number; readonly maxBytes: number; readonly maxAgeMs: number }
/** Cache material only. Each use reauthorizes against current manifest; no stale fallback. */
export interface KeyCustody {
  active(purpose: KeyPurpose): Promise<KeyDescriptor>;
  authorize(request: KeyRequest): Promise<KeyDescriptor>;
  withMaterial<T>(request: KeyRequest, use: (key: KeyObject) => Promise<T>): Promise<T>;
  invalidate(purpose: KeyPurpose, version: string): Promise<void>;
  dispose(): Promise<void>;
  readonly cacheLimits: CacheLimits;
}
/** Publish immutable purpose/version first; activation CAS must demote former active atomically.
 * Never reuse a version/material across purposes. Runtime has no administrative implementation. */
export interface KeyRotationControl {
  activate(purpose: KeyPurpose, version: string, expectedManifestRevision: number, operationId: string): Promise<number>;
  revoke(purpose: KeyPurpose, version: string, expectedManifestRevision: number, operationId: string): Promise<number>;
}
export function validateKeyRequest(r: KeyRequest): void {
  requireSecurity(!!r && ['session-lookup', 'oidc-lookup', 'oidc-browser-slot', 'csrf-proof', 'oidc-proof', 'pkce-envelope', 'token-envelope'].includes(r.purpose));
  requireSecurity(typeof r.version === 'string' && /^k[0-9]{4}$/.test(r.version) && ['read', 'issue'].includes(r.use));
  requireSecurity(r.kind === (['pkce-envelope', 'token-envelope'].includes(r.purpose) ? 'aes-256-gcm' : 'hmac-sha256'));
}
export function validateKeyUse(r: KeyRequest, d: KeyDescriptor, now: number): void {
  validateKeyRequest(r); integer(now); requireSecurity(!!d);
  integer(d.notBefore); integer(d.notAfter); integer(d.manifestRevision);
  requireSecurity(d.purpose === r.purpose && d.version === r.version && d.kind === r.kind && d.manifestRevision > 0 &&
    d.notAfter > d.notBefore && now >= d.notBefore && now < d.notAfter &&
    (d.state === 'active' || (r.use === 'read' && d.state === 'read-only')), 'DENIED');
}
export function validateCacheLimits(c: CacheLimits): void {
  requireSecurity(!!c); for (const n of [c.maxEntries, c.maxBytes, c.maxAgeMs]) integer(n);
  requireSecurity(c.maxEntries <= 32 && c.maxBytes <= 1024 && c.maxAgeMs <= 60000 &&
    (c.maxEntries === 0 ? c.maxBytes === 0 && c.maxAgeMs === 0 : c.maxBytes >= c.maxEntries * 32 && c.maxAgeMs > 0));
}
/** Sanitize unknown provider errors without copying cause, messages or material. */
export async function custodyBoundary<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); } catch (e) {
    throw new OperationalSecurityError(e instanceof OperationalSecurityError ? e.code : 'UNAVAILABLE');
  }
}
