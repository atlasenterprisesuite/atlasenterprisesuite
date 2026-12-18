import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const phases = ['Inventory and diagnosis','Scope and contracts','Reconcile with main','Adapters and services','OAuth and secrets','Audit and RBAC','Unit tests','Integration tests','E2E and security','Pull request','CI','Staging and rollback','Release and deployment','Production verification'];
const tasks = Object.freeze({node:'test:node',unit:'test:unit',integration:'test:integration',typecheck:'typecheck',build:'build'});
const ids = Object.keys(tasks);
const maxAttempts = 2;
const blocker = 'Production requires verified exact-SHA evidence and authorization';
const workflow = 'atlas-777-persistent-runner.yml';
const file = path.join('artifacts','atlas-777','ledger.json');
const fail = message => { throw new Error('P0: '+message); };
const requireThat = (condition,message) => { if (!condition) fail(message); };
const positive = x => Number.isSafeInteger(x) && x > 0;
const runId = x => typeof x === 'string' && /^[1-9][0-9]*$/.test(x);
const timestamp = x => typeof x === 'string' && Number.isFinite(Date.parse(x));
const now = () => new Date().toISOString();

function validateIdentity(i) {
  requireThat(i && typeof i.module === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(i.module), 'Invalid module identifier');
  requireThat(i.repository === 'atlasenterprisesuite/atlasenterprisesuite' && /^refs\/heads\/[a-zA-Z0-9._/-]+$/.test(i.ref) && /^[a-f0-9]{40}$/.test(i.sha), 'Invalid repository, ref or SHA identity');
  requireThat(runId(i.run_id) && positive(i.run_number) && positive(i.run_attempt), 'Invalid run identity');
}
const identityKeys = ['module','sha','repository','ref','run_id','run_number','run_attempt'];
function identityOf(i) { return Object.fromEntries(identityKeys.map(k=>[k,i[k]])); }
function sameIdentity(l,i) {
  validateIdentity(i);
  requireThat(identityKeys.every(k=>l[k]===i[k]), 'Ledger identity mismatch');
}
function evidencePhases(l) {
  return phases.map((name,index)=>{
    const task = index===6 ? l.queue[1] : index===7 ? l.queue[2] : null;
    if (task?.status==='verified') return {number:index+1,name,status:'verified',verified_at:task.evidence.at,evidence:[{kind:'github-actions-step',run_id:task.evidence.run_id,sha:l.sha,step:task.id}]};
    return {number:index+1,name,status:'unverified',evidence:[]};
  });
}
function refresh(l) {
  l.phases=evidencePhases(l);
  l.verified_count=l.phases.filter(p=>p.status==='verified').length;
  l.progress_percent=Math.floor(l.verified_count/phases.length*100);
  l.updated_at=now();
  return l;
}
export function createLedger(i) {
  validateIdentity(i);
  return refresh({schema_version:3,...identityOf(i),generated_at:now(),status:'blocked',blockers:[blocker],queue:ids.map(id=>({id,status:'pending',attempts:0,last_attempt:null,evidence:null})),restored_from:null});
}

function checkAttempt(a,l) {
  requireThat(a && runId(a.run_id) && positive(a.run_number) && a.run_number<=l.run_number && positive(a.run_attempt) && timestamp(a.at) && a.sha===l.sha, 'Invalid attempt evidence');
  requireThat(a.run_number!==l.run_number || (a.run_id===l.run_id && a.run_attempt===l.run_attempt), 'Attempt run identity mismatch');
}

export function validateLedger(l,i) {
  requireThat(l && typeof l==='object' && l.schema_version===3, 'Unsupported ledger schema');
  sameIdentity(l,i);
  requireThat(l.status==='blocked' && JSON.stringify(l.blockers)===JSON.stringify([blocker]) && timestamp(l.generated_at) && timestamp(l.updated_at), 'Invalid ledger contract');
  requireThat(Array.isArray(l.queue) && l.queue.length===ids.length, 'Invalid queue size');
  let unfinished=false;
  for (const [index,t] of l.queue.entries()) {
    requireThat(t?.id===ids[index] && Number.isInteger(t.attempts) && t.attempts>=0 && t.attempts<=maxAttempts, 'Invalid task or attempts');
    requireThat(['pending','running','failed','exhausted','verified'].includes(t.status), 'Invalid task status');
    requireThat(!unfinished || (t.status==='pending' && t.attempts===0), 'Invalid queue order');
    if(t.status!=='verified') unfinished=true;
    if(t.attempts===0) requireThat(t.status==='pending' && t.last_attempt===null, 'Invalid fresh task');
    else checkAttempt(t.last_attempt,l);
    if(t.status==='verified') {
      checkAttempt(t.evidence,l);
      requireThat(t.attempts>0 && t.evidence.exit_code===0 && t.evidence.run_id===t.last_attempt.run_id && t.evidence.run_number===t.last_attempt.run_number && t.evidence.run_attempt===t.last_attempt.run_attempt, 'Invalid success evidence');
    } else requireThat(t.evidence===null, 'Unexpected success evidence');
    if(t.status==='running') requireThat(t.attempts>0 && t.last_attempt.run_id===l.run_id, 'Invalid running task');
    if(t.status==='pending' || t.status==='failed') requireThat(t.attempts<maxAttempts, 'Attempt limit exceeded');
    if(t.status==='failed' || t.status==='exhausted') requireThat(t.attempts>0, 'Missing failed attempt');
    if(t.status==='exhausted') requireThat(t.attempts===maxAttempts, 'Invalid exhausted task');
  }
  const expected=evidencePhases(l);
  requireThat(JSON.stringify(l.phases)===JSON.stringify(expected) && l.verified_count===expected.filter(p=>p.status==='verified').length && l.progress_percent===Math.floor(l.verified_count/phases.length*100), 'Invalid phase evidence');
  if(l.restored_from!==null) {
    requireThat(l.restored_from && runId(l.restored_from.run_id) && positive(l.restored_from.run_number) && l.restored_from.run_number<l.run_number && positive(l.restored_from.run_attempt), 'Invalid restoration provenance');
  }
  return l;
}
export function nextTask(l) {
  validateLedger(l,identityOf(l));
  const t=l.queue.find(t=>t.status!=='verified');
  if (!t) return null;
  requireThat(t.status!=='exhausted' && t.status!=='running', 'Queue blocked: '+t.status);
  return t.id;
}
export function beginTask(l,i,id) {
  sameIdentity(l,i);
  requireThat(nextTask(l)===id, 'Task is not next in queue');
  const t=l.queue.find(t=>t.id===id);
  t.attempts++;t.status='running';t.last_attempt={run_id:i.run_id,run_number:i.run_number,run_attempt:i.run_attempt,sha:i.sha,at:now()};
  return refresh(l);
}
export function completeTask(l,i,id,code) {
  validateLedger(l,i);
  const t=l.queue.find(t=>t.id===id);
  requireThat(t?.status==='running' && t.last_attempt.run_id===i.run_id && Number.isInteger(code), 'No matching running task');
  t.status=code===0?'verified':t.attempts>=maxAttempts?'exhausted':'failed';
  t.evidence=code===0?{...t.last_attempt,at:now(),exit_code:0}:null;
  return refresh(l);
}
function priorIdentity(i,run) {
  requireThat(run && positive(run.id) && positive(run.run_number) && positive(run.run_attempt) && run.run_number<i.run_number && run.head_sha===i.sha && run.head_branch===i.ref.slice('refs/heads/'.length) && run.head_repository?.full_name===i.repository && run.repository?.full_name===i.repository && run.display_title==='ATLAS 777 ['+i.module+']' && run.status==='completed' && ['schedule','workflow_dispatch'].includes(run.event),'Prior run identity mismatch');
  return {...i,run_id:String(run.id),run_number:run.run_number,run_attempt:run.run_attempt};
}
export function resumeLedger(l,i,run) {
  const prev=priorIdentity(i,run);
  validateLedger(l,prev);
  const restored=structuredClone(l);
  Object.assign(restored,identityOf(i));
  restored.restored_from={run_id:prev.run_id,run_number:prev.run_number,run_attempt:prev.run_attempt};
  for(const t of restored.queue) if(t.status==='running') t.status=t.attempts>=maxAttempts?'exhausted':'pending';
  return validateLedger(refresh(restored),i);
}
export function writeLedger(target,l) {
  validateLedger(l,identityOf(l));
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const temporary=target+'.'+randomUUID()+'.tmp';
  let fd;
  try {
    fd=fs.openSync(temporary,'wx',0o600);
    fs.writeFileSync(fd,JSON.stringify(l,null,2)+'\n');
    fs.fsyncSync(fd); fs.closeSync(fd); fd=undefined;
    fs.renameSync(temporary,target);
  } finally {
    if(fd!==undefined) fs.closeSync(fd);
    if(fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
const apiRoot='https://api.github.com/repos/';
async function request(fetcher,token,url) {
  const res=await fetcher(url,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},signal:AbortSignal.timeout(30000)});
  requireThat(res.ok,'GitHub API status '+res.status);
  return res;
}
async function list(fetcher,token,url,key) {
  const obj=await (await request(fetcher,token,url)).json();
  requireThat(Array.isArray(obj[key]) && Number.isInteger(obj.total_count) && obj.total_count===obj[key].length,'Incomplete GitHub API listing');
  return obj[key];
}
async function listRuns(fetcher,token,url,query) {
  const runs=[];
  for(let page=1;page<=10;page++) {
    if(page>1) query.set('page',String(page));
    const obj=await (await request(fetcher,token,url+query)).json();
    requireThat(Array.isArray(obj.workflow_runs) && Number.isInteger(obj.total_count) && obj.total_count<=1000 && obj.total_count>=0,'Incomplete workflow run listing');
    runs.push(...obj.workflow_runs);
    if(runs.length===obj.total_count) {
      requireThat(new Set(runs.map(r=>r.id)).size===runs.length,'Unstable workflow run listing');
      return runs;
    }
    requireThat(obj.workflow_runs.length===100 && runs.length<obj.total_count,'Incomplete workflow run listing');
  }
  fail('Workflow run search limit exceeded');
}
const archiveLimit=65536;
function unpack(bytes) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-777-'));
  try {
    const archive=path.join(dir,'ledger.zip');fs.writeFileSync(archive,bytes,{mode:0o600});
    const listing=spawnSync('unzip',['-Z1',archive],{encoding:'utf8',maxBuffer:archiveLimit});
    requireThat(listing.status===0 && listing.stdout.trim()==='ledger.json','Unexpected archive contents');
    const contents=spawnSync('unzip',['-p',archive,'ledger.json'],{encoding:'utf8',maxBuffer:archiveLimit});
    requireThat(contents.status===0,'Invalid ledger archive');
    return JSON.parse(contents.stdout);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
export async function restoreLedger(i,token,fetcher=fetch) {
  validateIdentity(i);
  requireThat(i.run_attempt===1,'Use a new workflow dispatch, not a rerun attempt');
  requireThat(typeof token==='string' && token.length>0,'Missing GitHub read token');
  const root=apiRoot+i.repository+'/actions';
  const query=new URLSearchParams({head_sha:i.sha,branch:i.ref.slice('refs/heads/'.length),per_page:'100'});
  const runs=await listRuns(fetcher,token,root+'/workflows/'+workflow+'/runs?',query);
  const sameModule=runs.filter(r=>r.display_title==='ATLAS 777 ['+i.module+']' && String(r.id)!==i.run_id && r.run_number<i.run_number);
  for(const r of sameModule) priorIdentity(i,r);
  const run=sameModule.sort((a,b)=>b.run_number-a.run_number)[0];
  if(!run) return createLedger(i);
  const name='atlas-777-evidence-'+i.module+'-'+run.id+'-'+run.run_attempt;
  const artifacts=await list(fetcher,token,root+'/runs/'+run.id+'/artifacts?per_page=100','artifacts');
  const matches=artifacts.filter(a=>a.name===name);
  requireThat(matches.length===1,'Missing or ambiguous prior artifact');
  const a=matches[0];
  requireThat(a.expired===false && positive(a.id) && positive(a.size_in_bytes) && a.size_in_bytes<=archiveLimit && /^sha256:[a-f0-9]{64}$/.test(a.digest),'Invalid or expired artifact');
  const bytes=Buffer.from(await (await request(fetcher,token,root+'/artifacts/'+a.id+'/zip')).arrayBuffer());
  requireThat(bytes.length===a.size_in_bytes && 'sha256:'+createHash('sha256').update(bytes).digest('hex')===a.digest,'Artifact digest mismatch');
  return resumeLedger(unpack(bytes),i,run);
}
function environment() {
  return {module:process.env.ATLAS_MODULE||'global',sha:process.env.GITHUB_SHA,repository:process.env.GITHUB_REPOSITORY,ref:process.env.GITHUB_REF,run_id:process.env.GITHUB_RUN_ID,run_number:Number(process.env.GITHUB_RUN_NUMBER),run_attempt:Number(process.env.GITHUB_RUN_ATTEMPT)};
}
function executeQueue(l,i) {
  let installed=false;
  for(let id=nextTask(l);id;id=nextTask(l)) {
    const task=l.queue.find(t=>t.id===id);
    // No automatic replay of a known failed strategy on the same SHA.
    // Preserve the ledger and require a changed, independently reviewed candidate.
    requireThat(task.status!=='failed', 'LOOP BREAKER 777: failed strategy requires a new candidate: '+id);
    beginTask(l,i,id);writeLedger(file,l);
    let code=1;
    if(!installed) {
      const result=spawnSync('npm',['ci'],{stdio:'inherit',shell:false});
      installed=result.status===0;
    }
    if(installed) code=spawnSync('npm',['run',tasks[id]],{stdio:'inherit',shell:false}).status??1;
    completeTask(l,i,id,code);writeLedger(file,l);
    if(code!==0) fail('Task failed: '+id);
  }
}
async function main() {
  const i=environment();validateIdentity(i);
  const mode=process.argv[2];
  if(mode==='restore') {
    requireThat(!fs.existsSync(file),'Unexpected pre-existing ledger');
    writeLedger(file,await restoreLedger(i,process.env.GH_TOKEN));
  } else if(mode==='execute') {
    requireThat(process.env.ATLAS_EXECUTION_AUTHORIZED==='true','Execution not authorized');
    requireThat(!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN,'Unexpected token in execution environment');
    executeQueue(validateLedger(JSON.parse(fs.readFileSync(file,'utf8')),i),i);
  } else fail('Unknown runner mode');
  const l=validateLedger(JSON.parse(fs.readFileSync(file,'utf8')),i);
  console.log('ATLAS 777: '+l.queue.filter(t=>t.status==='verified').length+'/'+ids.length+' validation tasks; production fail-closed.');
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(e=>{ console.error(e.message);process.exitCode=1; });
}
