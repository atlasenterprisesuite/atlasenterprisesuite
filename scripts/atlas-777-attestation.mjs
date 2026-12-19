// Restricted, versioned evidence and repair contracts. Trust keys are configured
// independently from the input. A signature authenticates the configured signer,
// not Supabase itself; the signer must actually be an authorized collector.
import { createHash, createPublicKey, verify } from 'node:crypto';

const encode = values => Buffer.from(JSON.stringify(values),'utf8');
const hex = (s,n) => typeof s==='string' && new RegExp('^[a-f0-9]{'+n+'}$').test(s);
function requireSignature(bytes,key,signature) {
  const publicKey = key?.type==='public' ? key : createPublicKey(key);
  if (publicKey.asymmetricKeyType!=='ed25519' || typeof signature!=='string' ||
      !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null,bytes,publicKey,Buffer.from(signature,'base64'))) {
    throw new Error('P0: attestation signature invalid');
  }
}
export function canonicalConnectedLogs(input) {
  const p=input.provenance;
  const bytes=encode(['atlas-connected-logs-v1',input.sha,input.projectRef,input.windowStart,
    input.windowEnd,input.requestGroups,input.multiServiceGroups,p?.kind,p?.source,p?.observedAt]);
  return {bytes,reference:'sha256:'+createHash('sha256').update(bytes).digest('hex')};
}
export function verifyConnectedLogsAttestation(input,key) {
  const {bytes,reference}=canonicalConnectedLogs(input);
  if (input.provenance?.reference!==reference) throw new Error('P0: evidence digest mismatch');
  requireSignature(bytes,key,input.signature);
  return {reference};
}
export function canonicalRepairAuthorization(request) {
  return encode(['atlas-repair-authorization-v1',request.version,request.action,request.module,
    request.sha,request.nonce,request.issuedAt,request.expiresAt]);
}
export function verifyRepairAuthorization(request,key,scope) {
  if (request?.version!==1 || request.action!=='deduplicate-diagnostic-ledger' ||
      request.module!==scope.module || request.sha!==scope.sha ||
      !hex(request.sha,40) || !hex(request.nonce,32)) throw new Error('P0: repair scope invalid');
  const start=Date.parse(request.issuedAt),end=Date.parse(request.expiresAt);
  if (!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(scope.nowMs)||
      start>scope.nowMs||end<=scope.nowMs||end-start>300000) throw new Error('P0: repair authorization expired or invalid');
  requireSignature(canonicalRepairAuthorization(request),key,request.signature);
  return Object.freeze({action:request.action,module:request.module,sha:request.sha,nonce:request.nonce});
}
export function repairDiagnosticLedger(ledger,authorization) {
  if (authorization.action!=='deduplicate-diagnostic-ledger'||authorization.sha!==ledger.sha||
      authorization.module!==ledger.module) throw new Error('P0: repair target mismatch');
  const history=ledger.authorized_repairs??[];
  if (!Array.isArray(history)||history.length>=32||history.some(r=>r.nonce===authorization.nonce))
    throw new Error('P0: repair replay or ledger capacity');
  const rows=ledger.connected_logs_diagnostics??[];
  if (!Array.isArray(rows)||rows.length>64) throw new Error('P0: repair size invalid');
  const unique=new Map();
  for(const row of rows) {
    if (row.sha!==ledger.sha||!/^sha256:[a-f0-9]{64}$/.test(row.reference))
      throw new Error('P0: invalid diagnostic scope');
    if (unique.has(row.reference)&&JSON.stringify(unique.get(row.reference))!==JSON.stringify(row))
      throw new Error('P0: conflicting evidence requires review');
    unique.set(row.reference,row);
  }
  const result={nonce:authorization.nonce,action:authorization.action,removed:rows.length-unique.size};
  ledger.connected_logs_diagnostics=[...unique.values()];
  ledger.authorized_repairs=[...history,result];
  return result;
}
