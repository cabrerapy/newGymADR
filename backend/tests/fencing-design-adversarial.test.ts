import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RestoreSimulation, recover, recoveryEvidence } from './epoch-restore-fixtures.js';
import { assertLifecycleCommit, cleanupEligible, type MutationContext } from '../src/operational-security/lifecycle-retention.js';
function context(): MutationContext {
  return { sessionRef:'synthetic-session', familyRef:'synthetic-family', userRef:'synthetic-user', active:true,
    absoluteExpiresAt:1000, guard:{generation:1,sessionVersion:1,familyVersion:1,userVersion:1,tokenSetVersion:1,csrfVersion:1} };
}
const transport={originValid:true,csrfValid:true};

test('2O adversarial: cached serving snapshot permits stale check; acceptance needs current control',async () => {
  const sim=new RestoreSimulation(), before=sim.capture(), expected=context();
  await sim.transition('block');
  // Counterexample: a generation token and an earlier read alone cannot enforce revocation.
  assert.doesNotThrow(()=>assertLifecycleCommit(expected,expected,before,10,transport));
  assert.throws(()=>assertLifecycleCommit(expected,expected,sim.control.current(),10,transport));
});
test('2O adversarial: restored auth cannot erase independent session/user/family revocation',() => {
  const sim=new RestoreSimulation(), backup=context();
  for(const field of ['sessionVersion','userVersion','familyVersion'] as const) {
    // B preserved; restoring A never resets these authoritative counters.
    const authoritative={...backup,guard:{...backup.guard,[field]:2}};
    const restoredAuth=structuredClone(backup);
    assert.throws(()=>assertLifecycleCommit(restoredAuth,authoritative,sim.control.current(),10,transport));
    if(field==='sessionVersion') assert.throws(()=>assertLifecycleCommit(restoredAuth,{...authoritative,active:false},sim.control.current(),10,transport));
  }
});
test('2O adversarial: restoring revocation history reopens a context unless external generation survives',async () => {
  const sim=new RestoreSimulation(), backup=context();
  assert.throws(()=>assertLifecycleCommit(backup,{...backup,guard:{...backup.guard,userVersion:2}},sim.capture(),10,transport));
  // Counterexample: restore BOTH auth and revocation history under the same G.
  assert.doesNotThrow(()=>assertLifecycleCommit(backup,structuredClone(backup),sim.capture(),10,transport));
  await recover(sim);
  assert.throws(()=>assertLifecycleCommit(backup,structuredClone(backup),sim.capture(),10,transport));
});
test('2O adversarial: refresh finishing after revocation cannot pass acceptance gate',async () => {
  const sim=new RestoreSimulation(), expected=context(); let current=structuredClone(expected);
  let finish!: ()=>void;
  const remote=new Promise<void>(resolve=>{finish=resolve;});
  const acceptance=remote.then(()=>assertLifecycleCommit(expected,current,sim.control.current(),10,transport));
  current={...current,active:false,guard:{...current.guard,familyVersion:2,csrfVersion:2}};
  finish(); await assert.rejects(acceptance); assert.equal(current.active,false);
});
test('2O adversarial: delayed finalization denied after complete auth restore and reopening',async () => {
  const sim=new RestoreSimulation(); sim.seed('synthetic-oidc','oidc','pending');
  const ticket=sim.capture(), backup=sim.copy(); sim.mutate('synthetic-oidc',ticket,1,'consume');
  await recover(sim,backup);
  assert.throws(()=>sim.mutate('synthetic-oidc',ticket,2,'finalize'));
  assert.throws(()=>sim.mutate('synthetic-oidc',sim.capture(),1,'consume'));
  assert.equal(sim.row('synthetic-new-session'),undefined);
});
test('2O adversarial: unrelated receipt never permits retry after uncertain advance',async () => {
  const sim=new RestoreSimulation(); await sim.transition('block'); await sim.transition('detect');
  sim.control.loseNextResponse=true;
  await assert.rejects(sim.transition('advance',recoveryEvidence,'synthetic-uncertain'),{code:'UNCERTAIN'});
  assert.throws(()=>sim.reconcile('synthetic-recovery-1'));
  await assert.rejects(sim.transition('advance'),{code:'UNCERTAIN'});
  assert.equal(sim.reconcile('synthetic-uncertain'),'applied');
  assert.equal(sim.control.current().mode,'advanced'); assert.equal(sim.control.current().generation,2);
  const guard={...context(),guard:{...context().guard,generation:2}};
  assert.throws(()=>assertLifecycleCommit(guard,guard,sim.control.current(),10,transport));
});
test('2O adversarial: elapsed retention cannot justify deleting evidence with unfenced writers',() => {
  const e={now:10000,effectiveExpiresAt:1,retainUntil:2,terminal:true,dependencyRetainUntil:[3],
    dependenciesComplete:true,writersFenced:false,replayWindowClosed:false,independentGenerationRetired:false,auditHold:false};
  assert.equal(cleanupEligible(e),false);
  assert.equal(cleanupEligible({...e,writersFenced:true,independentGenerationRetired:true,auditHold:true}),false);
});
