import { randomUUID } from 'node:crypto';
import { LocalSessionDatabase } from '../src/infrastructure/session-dynamodb-local.js';
import { LocalPreauthenticationRepository } from '../src/preauthentication/repository.js';
import { LocalSidSessionAdapter } from '../src/session-finalization/sid-session-adapter.js';
import { LocalSyntheticSessionFinalizer } from '../src/session-finalization/coordinator.js';
import { encodeJ, userKey, type UserAuthority, type SyntheticIdentityPort, type SyntheticEpochAuthority,
  type SyntheticIdentityAssertion } from '../src/session-finalization/model.js';
import { preauthCrypto, preauthInput } from './preauthentication-fixtures.js';

export const jEpoch = 'synthetic-epoch-finalization';
export function userAuthority(id = 'synthetic-j-user', gym = 'synthetic-j-gym'): UserAuthority {
  return { epoch: jEpoch, version: 1, user: { id, cognitoSub: 'synthetic-j-sub', gymId: gym,
    status: 'active', roles: ['STUDENT'], effectiveRole: 'STUDENT' } };
}
/** Assertions live only in tests; no production or simulated JWT verifier is implemented. */
export async function finalizationFixture(db: LocalSessionDatabase, at: number, clock: () => Date,
  authority = userAuthority(), epochAuthority: SyntheticEpochAuthority = { scope: 'local-synthetic', current: async () => jEpoch }) {
  const c = preauthCrypto(at, clock);
  const claims = new Map<string, SyntheticIdentityAssertion>();
  const identities: SyntheticIdentityPort = { scope: 'local-synthetic', resolve: async ({ ref }) => {
    const a = claims.get(ref); if (!a) throw new Error('synthetic-untrusted-assertion'); return a;
  } };
  const preauth = await LocalPreauthenticationRepository.connect(db, c.locator, c.cipher, c.key, c.config, jEpoch, clock);
  const sid = await LocalSidSessionAdapter.connect(db, c.locator, epochAuthority, clock);
  const coordinator = await LocalSyntheticSessionFinalizer.connect(db, preauth, sid, identities, clock);
  async function input(ref = `synthetic-oidc-${randomUUID()}`, cookieHeader?: string) {
    const staged = await preauthInput(c, ref, cookieHeader);
    claims.set(ref, { scope: 'synthetic-test-only', ref, attemptVersion: 1, issuer: c.config.issuer, clientId: c.config.clientId,
      subject: authority.user.cognitoSub, applicationUserId: authority.user.id, gymId: authority.user.gymId, nonce: staged.nonce });
    return { staged, request: { stateIdentifier: staged.stateIdentifier, cookieHeader: staged.cookieHeader,
      consumeOperationId: staged.operationId, operationId: `synthetic-op-final-${randomUUID()}` } };
  }
  async function consume(f: Awaited<ReturnType<typeof input>>) {
    const result = await preauth.stageSynthetic(f.staged);
    claims.get(f.staged.transactionRef)!.attemptVersion = result.attemptVersion;
    const pkce = await preauth.consumeSynthetic(f.staged.stateIdentifier, f.staged.cookieHeader, f.staged.operationId);
    pkce.fill(0); f.staged.verifier.fill(0);
  }
  return { c, preauth, sid, coordinator, claims, identities, authority,
    authorityItem: encodeJ('USER', userKey(authority.user.id, authority.user.gymId), authority), input, consume };
}
