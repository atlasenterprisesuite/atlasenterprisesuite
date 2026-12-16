import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {evaluateClosure, verifyClosureEnvelope} from '../../scripts/atlas-777-closure.mjs';
const sha='a'.repeat(40);
const officialPhases=["Inventory and diagnosis","Scope and contracts","Reconcile with main","Adapters and services","OAuth and secrets","Audit and RBAC","Unit tests","Integration tests","E2E and security","Pull request","CI","Staging and rollback","Release and deployment","Production verification"];
const passing=()=>({ledger:{sha,phases:Array.from({length:14},(_,i)=>({name:officialPhases[i],number:i+1,status:'verified',evidence:[{ref:`proof-${i+1}` }]}))},evidence:{outcome:'PASS',sha},approval:{status:'approved',sha},production:{verified:true,sha,environment:'production'}});
test('fail closed with no evidence',()=>assert.deepEqual(evaluateClosure().close_allowed,false));
test('allows closure only with every gate verified',()=>assert.equal(evaluateClosure(passing()).outcome,'PASS'));
test('rejects missing phase evidence',()=>{const x=passing();x.ledger.phases[5].evidence=[];assert.equal(evaluateClosure(x).outcome,'BLOCKED')});
test('rejects stale exact-SHA approval',()=>{const x=passing();x.approval.sha='b'.repeat(40);assert.equal(evaluateClosure(x).close_allowed,false)});
test('rejects different deployed SHA',()=>{const x=passing();x.production.sha='b'.repeat(40);assert.equal(evaluateClosure(x).outcome,'BLOCKED')});
test('rejects missing production verification',()=>{const x=passing();x.production.verified=false;assert.equal(evaluateClosure(x).outcome,'BLOCKED')});
test('canonical observed FAIL remains FAIL',()=>{const x=passing();x.evidence.outcome='FAIL';assert.equal(evaluateClosure(x).outcome,'FAIL')});
test('rejects wrong environment',()=>{const x=passing();x.production.environment='staging';assert.equal(evaluateClosure(x).close_allowed,false)});

test('rejects duplicate phase identities',()=>{const x=passing();x.ledger.phases[1]={...x.ledger.phases[0]};assert.equal(evaluateClosure(x).close_allowed,false)});
test('blocks malformed phase records without throwing',()=>{const x=passing();x.ledger.phases[0]=null;assert.equal(evaluateClosure(x).close_allowed,false)});
test('blocks non-array phase collections without throwing',()=>{const x=passing();x.ledger.phases={};assert.equal(evaluateClosure(x).close_allowed,false)});

test('rejects unknown phase identities',()=>{const x=passing();x.ledger.phases[0].name='unofficial';assert.equal(evaluateClosure(x).close_allowed,false)});
test('rejects incorrect phase numbering',()=>{const x=passing();x.ledger.phases[0].number=99;assert.equal(evaluateClosure(x).close_allowed,false)});

test('runner cannot close even with all ledger phases verified but no trusted external inputs',()=>{const x=passing();const result=evaluateClosure({ledger:x.ledger});assert.equal(result.close_allowed,false);assert.equal(result.outcome,'BLOCKED');assert.ok(result.blockers.includes('canonical-evidence:not-pass'));assert.ok(result.blockers.includes('approval:missing-or-stale'));assert.ok(result.blockers.includes('production:not-verified'));});

test('signed closure envelope rejects tampering, wrong scope, expiration and untrusted key',()=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const now=1700000000000;
  const policy={publicKey:publicKey.export({type:'spki',format:'pem'}),issuer:'atlas-test',sha,module:'global',now};
  const payload=JSON.stringify({version:1,purpose:'atlas-777-closure',issuer:policy.issuer,sha,module:policy.module,issuedAt:now-1000,expiresAt:now+1000});
  const envelope={payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  assert.ok(verifyClosureEnvelope(envelope,policy));
  assert.equal(verifyClosureEnvelope({...envelope,payload:payload+' '},policy),null);
  for(const override of [{issuer:'other'},{sha:'b'.repeat(40)},{module:'other'},{now:now+1000},{publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}]) assert.equal(verifyClosureEnvelope(envelope,{...policy,...override}),null);
});
