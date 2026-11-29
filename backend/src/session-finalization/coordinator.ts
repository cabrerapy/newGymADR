import { PutItemCommand, TransactWriteItemsCommand, type Put, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, SESSION_LOCAL_TABLE } from '../infrastructure/session-dynamodb-local.js';
import { assertOidcLocalReady } from '../oidc-local/repository.js';
import { operationRef, syntheticRef, encodeOidc, OidcLocalError } from '../oidc-local/transaction.js';
import { LocalPreauthenticationRepository } from '../preauthentication/repository.js';
import { encodePreauth } from '../preauthentication/model.js';
import { encodeSession } from '../session/session-item.js';
import type { SessionRecord } from '../contracts/session.js';
import { exactObject, time } from '../transport/transport-error.js';
import { LocalSidSessionAdapter } from './sid-session-adapter.js';
import { encodeJ, identityFrom, validateAssertion, userKey, FinalizationError,
  type SyntheticIdentityPort, type UserAuthority, type FinalizationFence, type SessionBinding } from './model.js';

export interface SyntheticFinalizationInput {
  readonly stateIdentifier: string;
  readonly cookieHeader: string;
  readonly consumeOperationId: string;
  readonly operationId: string;
}
export interface FinalizationReceipt {
  readonly outcome: 'finalized' | 'closed' | 'restart-required';
  readonly version: 2;
}

/** Internal local-only coordination. It never validates JWTs or acts as a login handler. */
export class LocalSyntheticSessionFinalizer {
  private constructor(private readonly db: LocalSessionDatabase, private readonly preauth: LocalPreauthenticationRepository,
    private readonly sid: LocalSidSessionAdapter, private readonly identities: SyntheticIdentityPort, private readonly clock: () => Date) {}

  static async connect(db: LocalSessionDatabase, preauth: LocalPreauthenticationRepository, sid: LocalSidSessionAdapter,
    identities: SyntheticIdentityPort, clock: () => Date = () => new Date()): Promise<LocalSyntheticSessionFinalizer> {
    if (!(preauth instanceof LocalPreauthenticationRepository) || !(sid instanceof LocalSidSessionAdapter) ||
        identities?.scope !== 'local-synthetic' || typeof identities.resolve !== 'function') throw new FinalizationError('LOCAL_CONFIGURATION');
    await assertOidcLocalReady(db);
    return new LocalSyntheticSessionFinalizer(db, preauth, sid, identities, clock);
  }
  private safe(e: unknown): FinalizationError {
    if (e instanceof OidcLocalError && (e.code === 'STORAGE_UNAVAILABLE' || e.code === 'INVALID_RECORD')) return new FinalizationError(e.code);
    return new FinalizationError(e instanceof FinalizationError ? e.code : 'REJECTED');
  }
  private now(): number {
    try { return time(this.clock()); } catch { throw new FinalizationError('INVALID_INPUT'); }
  }
  private put(item: Record<string, AttributeValue>, old?: Record<string, AttributeValue>, liveConsumed = false): Put {
    return { TableName: SESSION_LOCAL_TABLE, Item: item,
      ...(old ? { ConditionExpression: '#payload = :old' + (liveConsumed ? ' AND #status = :consumed AND #version = :two AND expiresAt > :now' : ''),
        ExpressionAttributeNames: { '#payload': 'payload', ...(liveConsumed ? { '#status': 'status', '#version': 'version' } : {}) },
        ExpressionAttributeValues: { ':old': { S: old.payload!.S! }, ...(liveConsumed ? {
          ':consumed': { S: 'consumed' }, ':two': { N: '2' }, ':now': { N: String(this.now()) } } : {}) } }
        : { ConditionExpression: 'attribute_not_exists(PK)' }) };
  }
  private async single(put: Put): Promise<void> {
    try { await this.db.send(new PutItemCommand(put)); }
    catch (e) {
      if (e instanceof Error && 'code' in e && e.code === 'CONFLICT') throw new FinalizationError('CONFLICT');
      throw new FinalizationError('UNCERTAIN');
    }
  }

  async finalizeSynthetic(input: SyntheticFinalizationInput): Promise<{ scope: 'local-synthetic'; sid: string; session: SessionRecord }> {
    try {
      exactObject(input, ['stateIdentifier', 'cookieHeader', 'consumeOperationId', 'operationId']);
      if (typeof input.stateIdentifier !== 'string' || typeof input.cookieHeader !== 'string') throw new Error();
      operationRef(input.consumeOperationId); operationRef(input.operationId);
      input = { ...input };
      const snapshot = await this.preauth.inspectConsumedForSyntheticFinalization(input.stateIdentifier, input.cookieHeader, input.consumeOperationId);
      const { index, record, slot, vault } = snapshot, c = record.contract;
      if (await this.sid.currentEpoch() !== index.epoch) throw new FinalizationError('REJECTED');
      const suppliedAssertion = await this.identities.resolve(Object.freeze({ ref: index.ref, attemptVersion: index.attemptVersion,
        issuer: c.issuer, clientId: c.clientId }));
      validateAssertion(suppliedAssertion);
      const assertion = { ...suppliedAssertion };
      if (assertion.ref !== index.ref || assertion.attemptVersion !== index.attemptVersion || assertion.issuer !== c.issuer ||
          assertion.clientId !== c.clientId || !this.preauth.verifySyntheticFinalizationNonce(snapshot, assertion.nonce)) throw new FinalizationError('REJECTED');
      const authorityId = userKey(assertion.applicationUserId, assertion.gymId);
      const authority = await this.sid.read<UserAuthority>('USER', authorityId);
      if (!authority || authority.epoch !== index.epoch || authority.user.cognitoSub !== assertion.subject) throw new FinalizationError('REJECTED');
      identityFrom(authority.user); // Derive grants only from the persisted user and backend policy.

      // Reservation grants nothing. Any retry/new worker sees a collision before generating another SID.
      const pending: FinalizationFence = { epoch: index.epoch, ref: index.ref, operationId: input.operationId, status: 'pending', version: 1 };
      await this.single(this.put(encodeJ('FENCE', index.ref, pending)));
      const candidate = await this.sid.issueSyntheticCandidate();
      const now = this.now();
      if (now >= index.expiresAt || await this.sid.currentEpoch() !== index.epoch) throw new FinalizationError('REJECTED');
      const session: SessionRecord = { sessionIdHash: candidate.storageId, cognitoSubHash: authority.user.cognitoSub,
        applicationUserId: authority.user.id, gymId: authority.user.gymId, status: 'active', version: 1, csrfVersion: 1,
        createdAt: new Date(now), lastSeenAt: new Date(now), expiration: { idleExpiresAt: new Date(now + 900_000),
          absoluteExpiresAt: new Date(now + 3_600_000), effectiveExpiresAt: new Date(now + 900_000) } };
      const binding: SessionBinding = { epoch: index.epoch, ref: index.ref, operationId: input.operationId,
        storageId: candidate.storageId, applicationUserId: authority.user.id, subject: authority.user.cognitoSub,
        gymId: authority.user.gymId, authorityVersion: authority.version, createdAt: now, absoluteExpiresAt: now + 3_600_000 };
      const finalized: FinalizationFence = { ...pending, status: 'finalized', version: 2, storageId: candidate.storageId };
      const slotItem = encodePreauth('SLOT', slot.slot, slot), recordItem = encodeOidc(record);
      const vaultItem = encodePreauth('VAULT', vault.ref, vault), indexItem = encodePreauth('STATE', index.locator, index);
      const userItem = encodeJ('USER', authorityId, authority);
      const puts = [this.put(encodeJ('FENCE', index.ref, finalized), encodeJ('FENCE', index.ref, pending)),
        this.put(encodeSession(session)), this.put(encodeJ('BINDING', candidate.storageId, binding)),
        this.put(userItem, userItem), this.put(slotItem, slotItem), this.put(recordItem, recordItem, true),
        this.put(vaultItem, vaultItem), this.put(indexItem, indexItem)];
      try { await this.db.send(new TransactWriteItemsCommand({ TransactItems: puts.map(Put => ({ Put })) })); }
      catch (e) {
        if (e instanceof Error && 'code' in e && e.code === 'CONFLICT') throw new FinalizationError('CONFLICT');
        throw new FinalizationError('UNCERTAIN');
      }
      // If the cross-store epoch changed, withhold SID. This is not an external atomicity guarantee.
      if (!await this.sid.resolveStorageId(candidate.storageId)) throw new FinalizationError('UNCERTAIN');
      return { scope: 'local-synthetic', sid: candidate.sid, session };
    } catch (e) { throw this.safe(e); }
  }

  /** Trusted local reference only. Receipt is never a secret, execution grant, or SID recovery API. */
  async reconcileSynthetic(ref: string, operationId: string): Promise<FinalizationReceipt> {
    try {
      syntheticRef(ref); operationRef(operationId);
      for (let attempt = 0; attempt < 2; attempt++) {
        const fence = await this.sid.read<FinalizationFence>('FENCE', ref);
        if (fence) {
          if (fence.operationId !== operationId) throw new FinalizationError('REJECTED');
          if (fence.status === 'abandoned') return { outcome: 'closed', version: 2 };
          if (fence.status === 'finalized') {
            const resolved = await this.sid.resolveStorageId(fence.storageId!);
            return { outcome: resolved ? 'finalized' : 'closed', version: 2 };
          }
        }
        const current = await this.sid.currentEpoch();
        const abandoned: FinalizationFence = { epoch: fence?.epoch ?? current, ref, operationId, status: 'abandoned', version: 2 };
        try {
          await this.single(this.put(encodeJ('FENCE', ref, abandoned), fence ? encodeJ('FENCE', ref, fence) : undefined));
          return { outcome: 'restart-required', version: 2 };
        } catch (e) { if (!(e instanceof FinalizationError) || e.code !== 'CONFLICT') throw e; }
      }
      throw new FinalizationError('UNCERTAIN');
    } catch (e) { throw this.safe(e); }
  }
}
