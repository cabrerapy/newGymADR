import crypto from 'node:crypto';
import { cryptoFailure, CryptoBoundaryError } from './crypto-error.js';
import { assertKeyId, decodeCanonicalBase64url } from './encoding.js';

export type IdentifierKind = 'session' | 'oidc-transaction';
const formats = { session: 'v1', 'oidc-transaction': 'tx1' } as const;

export interface ParsedIdentifier {
  readonly kind: IdentifierKind;
  readonly keyId: string;
  readonly randomBytes: Buffer;
}

function format(kind: IdentifierKind): string {
  if (kind !== 'session' && kind !== 'oidc-transaction') throw new CryptoBoundaryError('INVALID_INPUT');
  return formats[kind];
}

/** Internal codec. Public issuance selects the active kid through KeyProvider. */
export function generateIdentifier(kind: IdentifierKind, keyId: string): string {
  assertKeyId(keyId);
  const prefix = format(kind);
  let bytes: Buffer | undefined;
  try {
    bytes = crypto.randomBytes(32);
    if (!Buffer.isBuffer(bytes) || bytes.length !== 32) throw new CryptoBoundaryError('CRYPTO_FAILURE');
    return `${prefix}.${keyId}.${bytes.toString('base64url')}`;
  } catch (error) {
    throw cryptoFailure(error);
  } finally { if (Buffer.isBuffer(bytes)) bytes.fill(0); }
}

export function parseIdentifier(value: unknown, kind: IdentifierKind): ParsedIdentifier {
  const prefix = format(kind);
  if (typeof value !== 'string' || value.length > 64) throw new CryptoBoundaryError('INVALID_INPUT');
  const parts = value.split('.');
  if (parts.length !== 3 || parts[0] !== prefix || parts[2]?.length !== 43) {
    throw new CryptoBoundaryError('INVALID_INPUT');
  }
  assertKeyId(parts[1]);
  return { kind, keyId: parts[1], randomBytes: decodeCanonicalBase64url(parts[2], 32, 32) };
}
