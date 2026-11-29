import { createHash } from 'node:crypto';
import { GetItemCommand, TransactWriteItemsCommand, type Put, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalAesGcm } from '../crypto/local-aes-gcm.js';
import { LocalStorageLocator } from '../crypto/storage-locator.js';
import { parseIdentifier } from '../crypto/identifiers.js';
import { LocalSessionDatabase, SESSION_LOCAL_TABLE } from '../infrastructure/session-dynamodb-local.js';
import { assertOidcLocalReady } from '../oidc-local/repository.js';
import { decodeOidc, encodeOidc, oidcKey, OidcLocalError, OIDC_RETENTION_MS, operationRef,
  syntheticRef, type SyntheticOidcRecord, type OidcReceipt } from '../oidc-local/transaction.js';
import { parseExpectedCookie } from '../transport/cookies.js';
import { consumeOidcContract, oidcContractProof, validatePkceS256, verifyConsumedOidcNonce, type OidcTransactionContract,
  type OidcTransportConfiguration } from '../transport/oidc.js';
import { sameProof, type LocalTransportProofKey } from '../transport/local-proof.js';
import { exactObject, time } from '../transport/transport-error.js';
import { decodePreauth, encodePreauth, pkceBinding, preauthKey, type StateIndex,
  type BrowserSlot, type PkceVault, type PreauthData, type PreauthKind } from './model.js';

export interface StageSyntheticAttempt {
  readonly transactionRef: string;
  readonly stateIdentifier: string;
  readonly nonce: string;
  readonly cookieHeader: string;
  readonly verifier: Buffer;
  readonly operationId: string;
}

/** Internal synthetic snapshot only; not a browser DTO or a reusable authorization grant. */
export interface ConsumedSyntheticAttempt {
  readonly index: StateIndex;
  readonly slot: BrowserSlot;
  readonly record: SyntheticOidcRecord;
  readonly vault: PkceVault;
}

/** No HTTP or production mode. All dependencies are explicit local-test composition. */
export class LocalPreauthenticationRepository {
  private constructor(private readonly db: LocalSessionDatabase, private readonly locator: LocalStorageLocator,
    private readonly cipher: LocalAesGcm, private readonly proofKey: LocalTransportProofKey,
    private readonly configuration: OidcTransportConfiguration, private readonly epoch: string,
    private readonly clock: () => Date) {}

  static async connect(db: LocalSessionDatabase, locator: LocalStorageLocator, cipher: LocalAesGcm,
    key: LocalTransportProofKey, config: OidcTransportConfiguration, epoch: string,
    clock: () => Date = () => new Date()): Promise<LocalPreauthenticationRepository> {
    let keySnapshot: LocalTransportProofKey, configSnapshot: OidcTransportConfiguration;
    try {
      if (!(locator instanceof LocalStorageLocator) || !(cipher instanceof LocalAesGcm) ||
          !/^synthetic-epoch-[a-z0-9-]{1,60}$/.test(epoch)) throw new Error();
      exactObject(config, ['publicOrigin', 'issuer', 'clientId', 'redirectUri']);
      if (new URL(config.publicOrigin).hostname !== 'public.invalid' || new URL(config.issuer).hostname !== 'issuer.invalid') throw new Error();
      keySnapshot = { ...key }; configSnapshot = { ...config };
    } catch { throw new OidcLocalError('LOCAL_CONFIGURATION'); }
    await assertOidcLocalReady(db);
    return new LocalPreauthenticationRepository(db, locator, cipher, keySnapshot, configSnapshot, epoch, clock);
  }

  private now(): number {
    try { return time(this.clock()); } catch { throw new OidcLocalError('INVALID_INPUT'); }
  }

  private async raw(key: Record<string, AttributeValue>) {
    try { return (await this.db.send(new GetItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: key, ConsistentRead: true }))).Item; }
    catch { throw new OidcLocalError('STORAGE_UNAVAILABLE'); }
  }

  private async data<T extends PreauthData>(kind: PreauthKind, id: string): Promise<T | null> {
    const item = await this.raw(preauthKey(kind, id));
    return item ? decodePreauth<T>(kind, id, item, this.epoch) : null;
  }

  private async record(ref: string): Promise<SyntheticOidcRecord> {
    const item = await this.raw(oidcKey(ref));
    if (!item) throw new OidcLocalError('NOT_FOUND');
    const r = decodeOidc(item, ref);
    if (time(r.contract.createdAt) > this.now() || (r.closedAt ?? 0) > this.now()) throw new OidcLocalError('INVALID_RECORD');
    return r;
  }

  private put(item: Record<string, AttributeValue>, old?: Record<string, AttributeValue>, live = false): Put {
    return { TableName: SESSION_LOCAL_TABLE, Item: item,
      ...(old ? { ConditionExpression: '#payload = :old' + (live ? ' AND expiresAt > :now AND #status = :pending AND #version = :one' : ''),
        ExpressionAttributeNames: { '#payload': 'payload', ...(live ? { '#status': 'status', '#version': 'version' } : {}) },
        ExpressionAttributeValues: { ':old': { S: old.payload!.S! }, ...(live ? { ':now': { N: String(this.now()) },
          ':pending': { S: 'pending' }, ':one': { N: '1' } } : {}) } }
        : { ConditionExpression: 'attribute_not_exists(PK)' }) };
  }

  private async write(puts: Put[]): Promise<void> {
    try { await this.db.send(new TransactWriteItemsCommand({ TransactItems: puts.map(Put => ({ Put })) })); }
    catch (e) {
      if (e instanceof Error && 'code' in e && e.code === 'CONFLICT') throw new OidcLocalError('CONFLICT');
      throw new OidcLocalError('UNCERTAIN');
    }
  }

  private async browser(cookieHeader: unknown): Promise<string> {
    try {
      const binding = parseExpectedCookie(cookieHeader, 'oidc');
      if (!binding) throw new Error();
      return await this.locator.deriveOidcBrowserSlot(binding);
    } catch { throw new OidcLocalError('REJECTED'); }
  }

  private async state(identifier: unknown): Promise<{ locator: string; raw: string }> {
    try {
      const parsed = parseIdentifier(identifier, 'oidc-transaction');
      try { return { locator: await this.locator.deriveOidcTransactionLocator(identifier as string), raw: parsed.randomBytes.toString('base64url') }; }
      finally { parsed.randomBytes.fill(0); }
    } catch { throw new OidcLocalError('REJECTED'); }
  }

  async stageSynthetic(input: StageSyntheticAttempt): Promise<{ attemptVersion: number; expiresAt: number }> {
    let verifier: Buffer | undefined;
    try {
      exactObject(input, ['transactionRef', 'stateIdentifier', 'nonce', 'cookieHeader', 'verifier', 'operationId']);
      syntheticRef(input.transactionRef); operationRef(input.operationId);
      if (!Buffer.isBuffer(input.verifier) || input.verifier.length < 43 || input.verifier.length > 128 ||
          !/^[A-Za-z0-9._~-]+$/.test(input.verifier.toString('ascii')) || input.verifier.some(b => b > 127)) throw new Error();
      verifier = Buffer.from(input.verifier);
      input = { ...input, verifier };
    } catch { throw new OidcLocalError('INVALID_INPUT'); }
    try {
      const state = await this.state(input.stateIdentifier), slotId = await this.browser(input.cookieHeader);
      const previousSlot = await this.data<BrowserSlot>('SLOT', slotId);
      if (previousSlot?.ref === input.transactionRef) throw new OidcLocalError('CONFLICT');
      const attemptVersion = (previousSlot?.attemptVersion ?? 0) + 1, now = this.now();
      const c = { ...this.configuration, transactionRef: input.transactionRef, attemptVersion,
        createdAt: new Date(now), expiresAt: new Date(now + 300_000), codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
        verifierHandle: `synthetic-verifier-${input.transactionRef.slice('synthetic-oidc-'.length)}` };
      const browser = parseExpectedCookie(input.cookieHeader, 'oidc')!;
      const contract: OidcTransactionContract = { ...c, keyId: this.proofKey.keyId, status: 'pending', version: 1,
        stateMac: oidcContractProof(c, 'state', state.raw, this.proofKey, new Date(now)),
        nonceMac: oidcContractProof(c, 'nonce', input.nonce, this.proofKey, new Date(now)),
        browserBindingMac: oidcContractProof(c, 'browser-binding', browser, this.proofKey, new Date(now)) };
      const record: SyntheticOidcRecord = { schemaVersion: 1, scope: 'local-synthetic', contract,
        retainUntil: now + 300_000 + OIDC_RETENTION_MS };
      const index: StateIndex = { epoch: this.epoch, locator: state.locator, slot: slotId, ref: input.transactionRef,
        attemptVersion, expiresAt: now + 300_000, retainUntil: record.retainUntil };
      const vault: PkceVault = { ...index, status: 'pending', envelope: await this.cipher.sealPreauthentication(verifier, pkceBinding(index, record)) };
      if (this.now() >= index.expiresAt) throw new OidcLocalError('REJECTED');
      const slot: BrowserSlot = { epoch: this.epoch, slot: slotId, ref: index.ref, attemptVersion, status: 'pending',
        expiresAt: index.expiresAt, retainUntil: Math.max(index.retainUntil, previousSlot?.retainUntil ?? 0) };
      const puts = [this.put(encodePreauth('STATE', index.locator, index)), this.put(encodePreauth('VAULT', index.ref, vault)),
        this.put(encodeOidc(record)), this.put(encodePreauth('SLOT', slotId, slot), previousSlot ? encodePreauth('SLOT', slotId, previousSlot) : undefined)];
      if (previousSlot?.status === 'pending') {
        const previous = await this.record(previousSlot.ref);
        const previousVault = await this.data<PkceVault>('VAULT', previousSlot.ref);
        if (!previousVault || previousVault.status !== 'pending' || previous.contract.status !== 'pending') throw new OidcLocalError('REJECTED');
        puts.push(...this.terminalPuts(previous, previousVault, input.operationId, false));
      }
      await this.write(puts);
      return { attemptVersion, expiresAt: index.expiresAt };
    } catch (e) { throw this.safe(e); }
    finally { verifier.fill(0); }
  }

  private safe(e: unknown): OidcLocalError {
    return new OidcLocalError(e instanceof OidcLocalError && e.code !== 'NOT_FOUND' ? e.code : 'REJECTED');
  }

  private terminalPuts(r: SyntheticOidcRecord, vault: PkceVault, operationId: string, consumed: boolean): Put[] {
    const now = this.now();
    const status = consumed ? 'consumed' : now >= time(r.contract.expiresAt) ? 'expired' : 'failed';
    const next: SyntheticOidcRecord = { ...r, contract: { ...r.contract, status, version: 2,
      ...(consumed ? { consumedAt: new Date(now) } : {}) }, closedAt: now, operationId };
    const { envelope: _envelope, ...metadata } = vault;
    return [this.put(encodeOidc(next), encodeOidc(r), consumed),
      this.put(encodePreauth('VAULT', vault.ref, { ...metadata, status: 'closed', operationId }), encodePreauth('VAULT', vault.ref, vault))];
  }

  private async locate(stateIdentifier: unknown, cookieHeader: unknown) {
    const state = await this.state(stateIdentifier), slotId = await this.browser(cookieHeader);
    const index = await this.data<StateIndex>('STATE', state.locator);
    if (!index || index.slot !== slotId || this.now() >= index.expiresAt) throw new OidcLocalError('REJECTED');
    const slot = await this.data<BrowserSlot>('SLOT', slotId);
    if (!slot || slot.status !== 'pending' || slot.ref !== index.ref || slot.attemptVersion !== index.attemptVersion ||
        this.now() >= slot.expiresAt) throw new OidcLocalError('REJECTED');
    const record = await this.record(index.ref), vault = await this.data<PkceVault>('VAULT', index.ref);
    if (!vault || vault.status !== 'pending' || record.contract.status !== 'pending' ||
        vault.locator !== index.locator || vault.slot !== index.slot) throw new OidcLocalError('REJECTED');
    pkceBinding(index, record); pkceBinding(vault, record);
    consumeOidcContract(record.contract, { method: 'GET', state: state.raw, cookieHeader, redirectUri: this.configuration.redirectUri },
      this.configuration, this.proofKey, new Date(this.now()), slot.attemptVersion);
    return { index, slot, record, vault };
  }

  /** Lookup does not reveal an arbitrary storage key, envelope or verifier. */
  async lookup(stateIdentifier: unknown, cookieHeader: unknown): Promise<{ attemptVersion: number; expiresAt: number }> {
    try { const { index } = await this.locate(stateIdentifier, cookieHeader); return { attemptVersion: index.attemptVersion, expiresAt: index.expiresAt }; }
    catch (e) { throw this.safe(e); }
  }

  /** Only the initial successful atomic winner receives a temporary Buffer. Caller must erase it. */
  async consumeSynthetic(stateIdentifier: unknown, cookieHeader: unknown, operationId: string): Promise<Buffer> {
    let verifier: Buffer | undefined;
    try {
      operationRef(operationId);
      const { index, slot, record, vault } = await this.locate(stateIdentifier, cookieHeader);
      verifier = await this.cipher.openPreauthentication(vault.envelope, pkceBinding(index, record));
      if (!validatePkceS256(verifier.toString('ascii'), record.contract.codeChallenge) || this.now() >= index.expiresAt) throw new Error();
      await this.write([...this.terminalPuts(record, vault, operationId, true),
        this.put(encodePreauth('SLOT', slot.slot, { ...slot, status: 'closed' }), encodePreauth('SLOT', slot.slot, slot))]);
      const result = verifier; verifier = undefined;
      return result;
    } catch (e) { throw this.safe(e); }
    finally { verifier?.fill(0); }
  }

  /** Additive read seam for 2J. No plaintext, reopening, or change to persisted 2H schemas. */
  async inspectConsumedForSyntheticFinalization(stateIdentifier: unknown, cookieHeader: unknown,
    consumeOperationId: string): Promise<ConsumedSyntheticAttempt> {
    try {
      operationRef(consumeOperationId);
      const state = await this.state(stateIdentifier), slotId = await this.browser(cookieHeader);
      const index = await this.data<StateIndex>('STATE', state.locator);
      const slot = await this.data<BrowserSlot>('SLOT', slotId);
      if (!index || !slot || index.slot !== slotId || slot.status !== 'closed' || slot.ref !== index.ref ||
          slot.attemptVersion !== index.attemptVersion || this.now() >= index.expiresAt || this.now() >= slot.expiresAt) throw new Error();
      const record = await this.record(index.ref), vault = await this.data<PkceVault>('VAULT', index.ref);
      if (!vault || vault.status !== 'closed' || vault.slot !== slotId || vault.locator !== index.locator ||
          record.contract.status !== 'consumed' || record.contract.version !== 2 || record.operationId !== consumeOperationId ||
          vault.operationId !== consumeOperationId) throw new Error();
      pkceBinding(index, record); pkceBinding(vault, record);
      const now = new Date(this.now()), browser = parseExpectedCookie(cookieHeader, 'oidc')!;
      if (!sameProof(record.contract.stateMac, oidcContractProof(record.contract, 'state', state.raw, this.proofKey, now, false)) ||
          !sameProof(record.contract.browserBindingMac, oidcContractProof(record.contract, 'browser-binding', browser, this.proofKey, now, false))) throw new Error();
      return { index, slot, record, vault };
    } catch (e) { throw this.safe(e); }
  }

  verifySyntheticFinalizationNonce(attempt: ConsumedSyntheticAttempt, nonce: unknown): boolean {
    return verifyConsumedOidcNonce(attempt.record.contract, nonce, this.configuration, this.proofKey,
      new Date(this.now()), attempt.slot.attemptVersion);
  }

  /** Reconciles the trusted synthetic reference; never returns material or a new execution grant. */
  async reconcileSynthetic(ref: string, operationId: string): Promise<OidcReceipt> {
    try {
      syntheticRef(ref); operationRef(operationId);
      for (let attempt = 0; attempt < 2; attempt++) {
        let r: SyntheticOidcRecord;
        try { r = await this.record(ref); }
        catch (e) { if (e instanceof OidcLocalError && e.code === 'NOT_FOUND') return { outcome: 'restart-required' }; throw e; }
        const vault = await this.data<PkceVault>('VAULT', ref);
        if (!vault) throw new OidcLocalError('REJECTED');
        pkceBinding(vault, r);
        if (r.contract.status !== 'pending') {
          if (vault.status !== 'closed' || vault.operationId !== r.operationId) throw new OidcLocalError('REJECTED');
          if (this.now() >= r.retainUntil) return { outcome: 'restart-required' };
          return { outcome: r.contract.status === 'consumed' && r.operationId === operationId ? 'consumed' : 'closed', version: r.contract.version };
        }
        if (vault.status !== 'pending') throw new OidcLocalError('REJECTED');
        const slot = await this.data<BrowserSlot>('SLOT', vault.slot);
        // A replaced attempt must already be terminal; inconsistent partial restore fails closed.
        if (!slot || slot.ref !== ref || slot.status !== 'pending' || slot.attemptVersion !== vault.attemptVersion) throw new OidcLocalError('REJECTED');
        try {
          await this.write([...this.terminalPuts(r, vault, operationId, false),
            this.put(encodePreauth('SLOT', slot.slot, { ...slot, status: 'closed' }), encodePreauth('SLOT', slot.slot, slot))]);
          return { outcome: 'closed', version: 2 };
        } catch (e) { if (!(e instanceof OidcLocalError) || e.code !== 'CONFLICT') throw e; }
      }
      throw new OidcLocalError('UNCERTAIN');
    } catch (e) { throw this.safe(e); }
  }
}
