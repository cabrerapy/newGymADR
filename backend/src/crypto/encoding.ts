import { CryptoBoundaryError } from './crypto-error.js';

export function assertKeyId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^k[0-9]{4}$/.test(value)) {
    throw new CryptoBoundaryError('INVALID_INPUT');
  }
}

/** Buffers have to roundtrip: Node's base64url decoder alone is permissive. */
export function decodeCanonicalBase64url(value: unknown, maxBytes: number, exactBytes?: number): Buffer {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 4 / 3) ||
      !/^[A-Za-z0-9_-]*$/.test(value)) throw new CryptoBoundaryError('INVALID_INPUT');
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length > maxBytes || (exactBytes !== undefined && decoded.length !== exactBytes) ||
      decoded.toString('base64url') !== value) throw new CryptoBoundaryError('INVALID_INPUT');
  return decoded;
}

export function boundedText(value: unknown, maxBytes = 256): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || /[\u0000-\u001f\u007f]/.test(value) ||
      Buffer.byteLength(value, 'utf8') > maxBytes || Buffer.from(value, 'utf8').toString('utf8') !== value) {
    throw new CryptoBoundaryError('INVALID_CONTEXT');
  }
}

/** Canonical framing only, not a cryptographic algorithm: uint32 BE lengths + bytes. */
export function encodeDomain(parts: readonly (string | Buffer)[]): Buffer {
  const buffers = [Buffer.from('ADR-CROSS-TLV1', 'ascii'), ...parts.map((part) =>
    typeof part === 'string' ? Buffer.from(part, 'utf8') : part)];
  if (buffers.length > 32 || buffers.some((part) => !Buffer.isBuffer(part) || part.length > 24_576) ||
      buffers.reduce((sum, part) => sum + part.length + 4, 0) > 65_536) {
    throw new CryptoBoundaryError('INVALID_INPUT');
  }
  return Buffer.concat(buffers.flatMap((part) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(part.length);
    return [size, part];
  }));
}
