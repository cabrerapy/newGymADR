export type SessionRepositoryErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_RECORD'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INACTIVE'
  | 'IDENTITY_MISMATCH'
  | 'STORAGE_UNAVAILABLE'
  | 'LOCAL_CONFIGURATION';

/** Internal codes only; no SDK cause, identifiers, table names or input in errors. */
export class SessionRepositoryError extends Error {
  constructor(readonly code: SessionRepositoryErrorCode) {
    super('La operación de sesión no pudo completarse.');
    this.name = 'SessionRepositoryError';
  }
}

export function errorName(error: unknown): string {
  return typeof error === 'object' && error !== null && 'name' in error
    ? String(error.name) : '';
}

export function toSessionStorageError(error: unknown): SessionRepositoryError {
  if (error instanceof SessionRepositoryError) return error;
  const name = errorName(error);
  if (name === 'ConditionalCheckFailedException' || name === 'TransactionConflictException') {
    return new SessionRepositoryError('CONFLICT');
  }
  if (name === 'TransactionCanceledException' && typeof error === 'object' && error !== null &&
      'CancellationReasons' in error && Array.isArray(error.CancellationReasons) &&
      error.CancellationReasons.some((reason: unknown) => typeof reason === 'object' && reason !== null &&
        'Code' in reason && (reason.Code === 'ConditionalCheckFailed' || reason.Code === 'TransactionConflict'))) {
    return new SessionRepositoryError('CONFLICT');
  }
  return new SessionRepositoryError('STORAGE_UNAVAILABLE');
}
