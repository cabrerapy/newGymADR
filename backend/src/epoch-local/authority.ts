import { GetItemCommand, PutItemCommand, TransactWriteItemsCommand } from '@aws-sdk/client-dynamodb';
import { OperationalSecurityError, reference, requireCurrentEpoch, requireSecurity, recoveryTransition,
  type EpochAuthority, type EpochSnapshot, type RecoveryEvent, type RecoveryEvidence } from '../operational-security/epoch.js';
import { EPOCH_LOCAL_TABLE, LocalEpochDatabase } from './database.js';
import { snapshot, same, epochKey, encodeState, decodeState, encodeReceipt, assertReceipt } from './model.js';
/** Persistent LOCAL test authority only. Not connected to any authentication repository. */
export class PersistentLocalEpochAuthority implements EpochAuthority {
  private constructor(private readonly db: LocalEpochDatabase, private readonly namespace: string,
    private readonly evidence: RecoveryEvidence) {}
  static async connect(db: LocalEpochDatabase, namespace: string, evidence: RecoveryEvidence) {
    requireSecurity(db instanceof LocalEpochDatabase); reference(namespace);
    requireSecurity(evidence && Object.keys(evidence).length === 5 && ['independentAuthorityVerified','previousWritersFenced',
      'oldContextsRejected','ownerAuthorized','checksPassed'].every(k => typeof evidence[k as keyof RecoveryEvidence] === 'boolean'));
    await db.ready(); return new PersistentLocalEpochAuthority(db,namespace,Object.freeze({ ...evidence }));
  }
  private async io(command: GetItemCommand | PutItemCommand | TransactWriteItemsCommand) {
    try { return await this.db.send(command); }
    catch(e) { throw new OperationalSecurityError(e instanceof OperationalSecurityError ? e.code :
      command instanceof GetItemCommand ? 'UNAVAILABLE' : 'UNCERTAIN'); }
  }
  /** Explicit fixture bootstrap only: starts BLOCKED, never silently recreated by read/connect. */
  async initializeSynthetic(): Promise<void> {
    await this.io(new PutItemCommand({ TableName: EPOCH_LOCAL_TABLE,
      Item: encodeState(this.namespace,{ scope: 'local-contract', generation: 1, revision: 1, mode: 'blocked' }),
      ConditionExpression: 'attribute_not_exists(PK)' }));
  }
  async read(): Promise<EpochSnapshot> {
    const result = await this.io(new GetItemCommand({ TableName: EPOCH_LOCAL_TABLE, Key: epochKey(this.namespace), ConsistentRead: true }));
    requireSecurity(result.Item, 'UNAVAILABLE'); const state = decodeState(this.namespace,result.Item);
    if(state.revision > 1) {
      const operationId = result.Item.operationId!.S!;
      const receipt = (await this.io(new GetItemCommand({ TableName: EPOCH_LOCAL_TABLE,
        Key: epochKey(this.namespace,operationId), ConsistentRead: true }))).Item;
      try {
        requireSecurity(typeof receipt?.payload?.S === 'string' && receipt.payload.S.length < 2000, 'UNCERTAIN');
        const parsed = JSON.parse(receipt.payload.S);
        assertReceipt(this.namespace,operationId,parsed.before,state,receipt);
        requireSecurity(this.legal(snapshot(parsed.before),state), 'UNCERTAIN');
      } catch { throw new OperationalSecurityError('UNCERTAIN'); }
    }
    return state;
  }
  verifyEpoch(generation: number) { return requireCurrentEpoch(this,generation); }
  async transition(expected: EpochSnapshot, event: RecoveryEvent, operationId: string) {
    return this.compareAndSet(expected,recoveryTransition(snapshot(expected),event,this.evidence),operationId);
  }
  private legal(expected: EpochSnapshot, next: EpochSnapshot): boolean {
    const events: RecoveryEvent[] = ['block','detect','advance','invalidate','authorize','resume'];
    return events.some(event => { try { return same(recoveryTransition(expected,event,this.evidence),next); } catch { return false; } });
  }
  async compareAndSet(expected: EpochSnapshot, next: EpochSnapshot, operationId: string): Promise<EpochSnapshot> {
    expected = snapshot(expected); next = snapshot(next); reference(operationId);
    requireSecurity(this.legal(expected,next), 'DENIED');
    requireSecurity(same(await this.read(),expected), 'CONFLICT');
    const old = encodeState(this.namespace,expected);
    await this.io(new TransactWriteItemsCommand({ TransactItems: [
      { Put: { TableName: EPOCH_LOCAL_TABLE, Item: encodeState(this.namespace,next,operationId),
        ConditionExpression: '#entity = :entity AND #payload = :before', ExpressionAttributeNames: { '#entity': 'entity', '#payload': 'payload' },
        ExpressionAttributeValues: { ':entity': old.entity, ':before': old.payload } } },
      { Put: { TableName: EPOCH_LOCAL_TABLE, Item: encodeReceipt(this.namespace,operationId,expected,next), ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
    return next;
  }
  /** Exact operation evidence only. Does not grant authorization, replay writes or return credentials. */
  async reconcile(expected: EpochSnapshot, next: EpochSnapshot, operationId: string): Promise<{ outcome: 'applied'; current: EpochSnapshot }> {
    expected = snapshot(expected); next = snapshot(next); reference(operationId);
    const { Item } = await this.io(new GetItemCommand({ TableName: EPOCH_LOCAL_TABLE, Key: epochKey(this.namespace,operationId), ConsistentRead: true }));
    assertReceipt(this.namespace,operationId,expected,next,Item);
    const current = await this.read();
    requireSecurity(current.revision >= next.revision && current.generation >= next.generation &&
      (current.revision !== next.revision || same(current,next)), 'UNCERTAIN');
    return { outcome: 'applied', current };
  }
  /** A check alone cannot fence another store: integration deliberately unavailable. */
  async requireAuthenticationFencing(): Promise<never> { throw new OperationalSecurityError('DENIED'); }
}
