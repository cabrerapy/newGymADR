export type DomainErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_STATE'
  | 'DUPLICATE'
  | 'VERSION_CONFLICT'
  | 'GYM_MISMATCH'
  | 'CAPACITY'
  | 'UNASSIGNED'
  | 'TIME_CONFLICT'
  | 'INVALID_DATE'
  | 'AMBIGUOUS_TIME'
  | 'NONEXISTENT_TIME'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'PAST_OCCURRENCE';
export class GymDomainError extends Error {
  readonly code: DomainErrorCode;
  constructor(code: DomainErrorCode) {
    super('La operación de dominio no pudo completarse.');
    this.name = 'GymDomainError';
    this.code = code;
  }
}
export function demand(ok: unknown, code: DomainErrorCode = 'INVALID_INPUT'): asserts ok {
  if (!ok) throw new GymDomainError(code);
}
export function id(value: unknown): asserts value is string {
  demand(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value));
}
export function whole(
  value: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER - 1,
): asserts value is number {
  demand(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max);
}
export function exact(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): asserts value is Record<string, unknown> {
  demand(
    !!value &&
      typeof value === 'object' &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value)),
  );
  const keys = Reflect.ownKeys(value);
  demand(
    keys.every(
      (k) =>
        typeof k === 'string' &&
        [...required, ...optional].includes(k) &&
        'value' in (Object.getOwnPropertyDescriptor(value, k) ?? {}),
    ) && required.every((k) => Object.hasOwn(value, k)),
  );
}
export function label(value: unknown, max = 100): string {
  demand(typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value));
  const s = value.normalize('NFC').trim();
  demand(s.length > 0 && s.length <= max);
  return s;
}
