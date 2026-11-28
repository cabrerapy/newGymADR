export type TransportErrorCode = 'INVALID_COOKIE' | 'INVALID_CONFIGURATION' | 'ORIGIN_DENIED' |
  'INVALID_REQUEST' | 'INVALID_PROOF' | 'OIDC_REJECTED';

export class LocalTransportError extends Error {
  constructor(readonly code: TransportErrorCode) {
    super('La validación local de transporte no pudo completarse.');
    this.name = 'LocalTransportError';
  }
}

export function time(value: Date): number {
  const timestamp = value instanceof Date ? Date.prototype.getTime.call(value) : NaN;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new LocalTransportError('INVALID_REQUEST');
  }
  return timestamp;
}

export function exactObject(value: unknown, fields: readonly string[]): asserts value is Record<string, unknown> {
  try {
    if (typeof value !== 'object' || value === null || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
        Reflect.ownKeys(value).length !== fields.length || fields.some((field) =>
          !('value' in (Object.getOwnPropertyDescriptor(value, field) ?? {})))) throw new Error();
  } catch { throw new LocalTransportError('INVALID_REQUEST'); }
}
