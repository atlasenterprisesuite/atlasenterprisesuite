// Only projections of existing authenticated execution and memory read contracts.
// Never call provider readiness, task mutation, shell, or GitHub write operations.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = new Set(['draft','now','next','blocked','awaiting_approval','completed','delegated','automatable','discarded','failed','cancelled']);
const MAX_ROWS = 500;
type Row = Record<string, unknown>;
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_record');
  return value as Row;
}
function str(value: unknown, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error('invalid_text');
  return value;
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw Error('invalid_collection');
  return value.map(row);
}
function state(value: unknown): string {
  const s = str(value);
  if (!STATES.has(s)) throw Error('unknown_status');
  return s;
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw Error('invalid_count');
  return value;
}
export type MissionSnapshot = {
  workflowId: string;
  workflowStatus: string;
  tasks: { id: string; title: string; module: string; status: string }[];
  evidence: { id: string; kind: string; taskId: string; recordedVerified: boolean; createdAt: string }[];
  memory: { total: number; approved: number } | null;
  loadedAt: string;
};
export type MissionDependencies = {
  session: () => string;
  scope: () => Promise<{ organizationId: string; active: boolean }>;
  authorizedJson: (path: string, init: RequestInit) => Promise<unknown>;
};
export async function loadMissionControl(deps: MissionDependencies, workflowId: string, signal?: AbortSignal): Promise<MissionSnapshot> {
  if (!UUID.test(workflowId)) throw Error('workflow_id_required');
  const session = deps.session();
  if (!session) throw Error('identity_required');
  const guard = () => {
    signal?.throwIfAborted();
    if (deps.session() !== session) throw Error('session_changed');
  };
  guard();
  const scope = await deps.scope();
  guard();
  if (!scope.active || !UUID.test(scope.organizationId)) throw Error('active_organization_required');
  const org = scope.organizationId;
  const check = async () => {
    guard();
    for (const permission of ['analytics.read','execution.read']) {
      const allowed = await deps.authorizedJson('/rest/v1/rpc/has_identity_permission', {
        method:'POST', body:JSON.stringify({o:org,p:permission}), cache:'no-store', signal
      });
      guard();
      if (allowed !== true) throw Error('permission_required');
    }
  };
  await check();
  const payload = row(await deps.authorizedJson('/functions/v1/atlas-execution', {
    method:'POST', body:JSON.stringify({operation:'get_state',organization_id:org,workflow_id:workflowId}), cache:'no-store', signal
  }));
  guard();
  const workflow = row(payload.workflow);
  if (payload.ok !== true || workflow.id !== workflowId || workflow.org_id !== org) throw Error('scope_mismatch');
  const ids = new Set<string>();
  const tasks = rows(payload.tasks).map(t => {
    const id = str(t.id);
    if (t.org_id !== org || t.workflow_id !== workflowId || ids.has(id)) throw Error('scope_mismatch');
    ids.add(id);
    return {id,title:str(t.title,500),module:str(t.module),status:state(t.status)};
  });
  const evidenceIds = new Set<string>();
  const evidence = rows(payload.evidence).map(e => {
    const id = str(e.id), taskId = str(e.task_id), createdAt = str(e.created_at);
    if (e.org_id !== org || !ids.has(taskId) || evidenceIds.has(id) || typeof e.verified !== 'boolean' || !Number.isFinite(Date.parse(createdAt))) throw Error('invalid_evidence');
    evidenceIds.add(id);
    return {id,taskId,kind:str(e.kind),recordedVerified:e.verified,createdAt};
  });
  let memory: MissionSnapshot['memory'] = null;
  try {
    const m = row(await deps.authorizedJson('/functions/v1/atlas-memory?api=memory-stats', {
      method:'GET',headers:{'x-atlas-org-id':org},cache:'no-store',signal
    }));
    guard();
    if (m.ok !== true || m.organization_id !== org) throw Error('scope_mismatch');
    const stats = row(m.stats), total = count(stats.total_records), approved = count(stats.approved);
    if (approved > total) throw Error('invalid_count');
    memory = {total,approved};
  } catch { guard(); }
  const current = await deps.scope();
  guard();
  if (!current.active || current.organizationId !== org) throw Error('scope_changed');
  await check();
  return {workflowId,workflowStatus:state(workflow.status),tasks,evidence,memory,loadedAt:new Date().toISOString()};
}
