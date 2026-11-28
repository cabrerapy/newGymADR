const codes = ['INVALID_INPUT', 'INVALID_CONTEXT', 'INVALID_ENVELOPE',
  'INVALID_KEY', 'KEY_UNAVAILABLE', 'KEY_NOT_ALLOWED',
  'LOCAL_ONLY', 'CRYPTO_FAILURE', 'NONCE_LIMIT'] as const;
export type CryptoErrorCode = typeof codes[number];

/** Never preserve the native error, its message, input or cause. */
export class CryptoBoundaryError extends Error {
  readonly code: CryptoErrorCode;
  constructor(code: CryptoErrorCode) {
    super('La operación criptográfica local no pudo completarse.');
    this.name = 'CryptoBoundaryError';
    this.code = codes.includes(code) ? code : 'CRYPTO_FAILURE';
  }
}

export function cryptoFailure(error: unknown): CryptoBoundaryError {
  try {
    if (error instanceof CryptoBoundaryError) {
      // Rebuild even typed provider errors: messages, causes and extra fields may contain secrets.
      const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
      return new CryptoBoundaryError(descriptor?.value);
    }
  } catch { /* Untrusted error objects must not compromise error sanitization. */ }
  return new CryptoBoundaryError('CRYPTO_FAILURE');
}

export function clockTimestamp(clock: () => Date): number {
  const now = clock();
  if (!(now instanceof Date) || !Number.isSafeInteger(now.getTime()) || now.getTime() < 0) {
    throw new CryptoBoundaryError('INVALID_CONTEXT');
  }
  return now.getTime();
}
