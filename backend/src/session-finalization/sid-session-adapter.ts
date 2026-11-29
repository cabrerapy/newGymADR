import { GetItemCommand } from '@aws-sdk/client-dynamodb';
import { LocalStorageLocator, validateStorageLocator } from '../crypto/storage-locator.js';
import { LocalSessionDatabase, SESSION_LOCAL_TABLE } from '../infrastructure/session-dynamodb-local.js';
import { DynamoDBLocalSessionRepository } from '../session/dynamodb-session-repository.js';
import { isSessionActive } from '../session/session.js';
import { time } from '../transport/transport-error.js';
import { assertOidcLocalReady } from '../oidc-local/repository.js';
import { decodeJ, jKey, userKey, storageId, epoch, identityFrom, FinalizationError,
  type SyntheticEpochAuthority, type FinalizationFence, type SessionBinding, type UserAuthority, type JData, type JKind } from './model.js';

/** This mapping is a LOCAL namespace over a real HMAC, never a production SID or a raw bearer. */
export function storageIdFromLocator(locator: string): string {
  try {
    validateStorageLocator(locator, 'session');
    const [, , kid, mac] = locator.split('#');
    return `synthetic-sid-v1-${kid}-${mac}`;
  } catch { throw new FinalizationError('CRYPTO_FAILURE'); }
}

export class LocalSidSessionAdapter {
  private readonly sessions: DynamoDBLocalSessionRepository;
  private constructor(private readonly db: LocalSessionDatabase, private readonly locator: LocalStorageLocator,
    private readonly authority: SyntheticEpochAuthority, private readonly clock: () => Date) {
    this.sessions = new DynamoDBLocalSessionRepository(db, clock);
  }
  static async connect(db: LocalSessionDatabase, locator: LocalStorageLocator, authority: SyntheticEpochAuthority,
    clock: () => Date = () => new Date()): Promise<LocalSidSessionAdapter> {
    if (!(locator instanceof LocalStorageLocator) || authority?.scope !== 'local-synthetic' || typeof authority.current !== 'function') throw new FinalizationError('LOCAL_CONFIGURATION');
    await assertOidcLocalReady(db);
    return new LocalSidSessionAdapter(db, locator, authority, clock);
  }
  async issueSyntheticCandidate(): Promise<{ sid: string; storageId: string }> {
    try {
      const sid = await this.locator.generateSessionIdentifier();
      return { sid, storageId: storageIdFromLocator(await this.locator.deriveSessionLocator(sid)) };
    } catch { throw new FinalizationError('CRYPTO_FAILURE'); }
  }
  async deriveSyntheticStorageId(sid: string): Promise<string> {
    try { return storageIdFromLocator(await this.locator.deriveSessionLocator(sid)); }
    catch { throw new FinalizationError('CRYPTO_FAILURE'); }
  }
  async read<T extends JData>(kind: JKind, id: string): Promise<T | null> {
    let item;
    try { item = (await this.db.send(new GetItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: jKey(kind, id), ConsistentRead: true }))).Item; }
    catch { throw new FinalizationError('STORAGE_UNAVAILABLE'); }
    return item ? decodeJ<T>(kind, id, item) : null;
  }
  async currentEpoch(): Promise<string> {
    try { const e = await this.authority.current(); epoch(e); return e; }
    catch { throw new FinalizationError('STORAGE_UNAVAILABLE'); }
  }
  async resolveSyntheticSid(sid: string) {
    return this.resolveStorageId(await this.deriveSyntheticStorageId(sid));
  }
  /** Internal storage-id lookup, not a substitute bearer API. Returns no SID. */
  async resolveStorageId(id: string) {
    storageId(id);
    const binding = await this.read<SessionBinding>('BINDING', id);
    if (!binding) return null;
    const current = await this.currentEpoch();
    const fence = await this.read<FinalizationFence>('FENCE', binding.ref);
    const authority = await this.read<UserAuthority>('USER', userKey(binding.applicationUserId, binding.gymId));
    let session;
    try { session = await this.sessions.get(id); } catch { throw new FinalizationError('STORAGE_UNAVAILABLE'); }
    let now: Date;
    try { now = new Date(time(this.clock())); } catch { throw new FinalizationError('INVALID_INPUT'); }
    if (!session || !fence || !authority || current !== binding.epoch || fence.epoch !== current || authority.epoch !== current ||
        fence.status !== 'finalized' || fence.operationId !== binding.operationId || fence.storageId !== id ||
        authority.version !== binding.authorityVersion || authority.user.status !== 'active' ||
        authority.user.cognitoSub !== binding.subject || session.applicationUserId !== binding.applicationUserId ||
        session.cognitoSubHash !== binding.subject || session.gymId !== binding.gymId ||
        session.createdAt.getTime() !== binding.createdAt || session.expiration.absoluteExpiresAt.getTime() !== binding.absoluteExpiresAt ||
        !isSessionActive(session, now)) return null;
    // Recheck epoch after reads: a production cross-store epoch still needs its own protocol.
    if (await this.currentEpoch() !== current) return null;
    return { scope: 'local-synthetic' as const, session, user: authority.user, identity: identityFrom(authority.user) };
  }
}
