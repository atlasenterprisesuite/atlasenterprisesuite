import fs from 'node:fs';
import path from 'node:path';
import { ATLAS_PHASES, evaluateClosure } from './atlas-777-closure.mjs';

const moduleId = process.env.ATLAS_MODULE || 'global';
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(moduleId)) {
  console.error('P0: Invalid module identifier');
  process.exit(1);
}
const phases = ATLAS_PHASES;
const dir = path.join('artifacts','atlas-777');
const file = path.join(dir,'ledger.json');
fs.mkdirSync(dir,{recursive:true});
const now = new Date().toISOString();
const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null;
const evidence = existing || {
  schema_version: 2,
  module: moduleId,
  run_id: process.env.GITHUB_RUN_ID || null,
  sha: process.env.GITHUB_SHA || null,
  generated_at: now,
  status: 'blocked',
  phases: phases.map((name,index)=>({number:index+1,name,status:'unverified',evidence:[]})),
  blockers: ['Production requires verified exact-SHA evidence and authorization']
};
if (evidence.module !== moduleId || evidence.sha !== (process.env.GITHUB_SHA || null)) {
  throw new Error('P0: Ledger identity mismatch');
}
const phase = Number(process.env.ATLAS_PHASE || 0);
if (phase) {
  const allowed = {7:'unit',8:'integration',11:'ci'};
  if (!Object.hasOwn(allowed,phase) || process.env.ATLAS_STEP_RESULT !== 'success') {
    throw new Error('P0: Invalid or unverified phase result');
  }
  const item = evidence.phases[phase-1];
  item.status = 'verified';
  item.verified_at = now;
  item.evidence = [{kind:'github-actions-step',run_id:evidence.run_id,sha:evidence.sha,step:allowed[phase]}];
}
evidence.updated_at = now;
evidence.verified_count = evidence.phases.filter(p=>p.status==='verified').length;
evidence.progress_percent = Math.floor(evidence.verified_count / phases.length * 100);
const closure = evaluateClosure({ledger: evidence});
// The runner has no trusted production or approval provider yet. Never infer either.
evidence.closure = closure;
evidence.blockers = closure.blockers;
evidence.status = closure.outcome.toLowerCase();
fs.writeFileSync(file,JSON.stringify(evidence,null,2)+'\n');
console.log(`ATLAS 777: ${evidence.verified_count}/14 evidence-backed phase checkpoints; production fail-closed.`);
