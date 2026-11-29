import { encodeDomain, decodeCanonicalBase64url } from './encoding.js';
import { CryptoBoundaryError } from './crypto-error.js';
import { validateStorageLocator } from './storage-locator.js';

export interface PreauthenticationBinding {
  readonly schemaVersion: 1;
  readonly purpose: 'pkce';
  readonly epoch: string;
  readonly transactionLocator: string;
  readonly browserSlot: string;
  readonly attemptVersion: number;
  readonly publicOrigin: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly expiresAt: number;
}

/** Preauth has no user, gym or invented session; distinct AAD and key purpose. */
export function encodePreauthenticationBinding(b: PreauthenticationBinding): Buffer {
  try {
    const fields = ['schemaVersion', 'purpose', 'epoch', 'transactionLocator', 'browserSlot', 'attemptVersion',
      'publicOrigin', 'issuer', 'clientId', 'redirectUri', 'codeChallenge', 'expiresAt'];
    if (!b || ![Object.prototype, null].includes(Object.getPrototypeOf(b)) || Reflect.ownKeys(b).length !== fields.length ||
        fields.some(f => !('value' in (Object.getOwnPropertyDescriptor(b, f) ?? {}))) ||
        b.schemaVersion !== 1 || b.purpose !== 'pkce' || !/^synthetic-epoch-[a-z0-9-]{1,60}$/.test(b.epoch) ||
        !/^BROWSER#v1#k[0-9]{4}#[0-9a-f]{64}$/.test(b.browserSlot) ||
        !Number.isSafeInteger(b.attemptVersion) || b.attemptVersion < 1 ||
        !Number.isSafeInteger(b.expiresAt) || b.expiresAt < 0) throw new Error();
    validateStorageLocator(b.transactionLocator, 'oidc-transaction');
    decodeCanonicalBase64url(b.codeChallenge, 32, 32).fill(0);
    for (const v of [b.publicOrigin, b.issuer, b.clientId, b.redirectUri]) {
      if (typeof v !== 'string' || !v.length || v.length > 512 || /[^\x21-\x7e]/.test(v)) throw new Error();
    }
    return encodeDomain(['adr-cross', 'local-test', 'preauthentication', '1', ...fields.map(f => String(b[f as keyof PreauthenticationBinding]))]);
  } catch { throw new CryptoBoundaryError('INVALID_CONTEXT'); }
}
