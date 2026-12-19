// ATLAS project kick-off admin (phase 1, ATLAS Storage).
// Session-authenticated administration of template sets, templates and
// runs. Reads require kickoff.read, writes require kickoff.manage; every
// query is additionally scoped to the caller's organization and RLS
// enforces the same boundary in PostgREST. Drive is phase 2: creating a
// set or template with a Drive destination is rejected with
// drive_destination_not_implemented.
import {
  KICKOFF_LIMITS,
  normalizeProjectType,
  resolveTargetName,
  sanitizeFileName
} from '../_shared/atlas-kickoff.ts';
import {
  KICKOFF_PROJECT_URL,
  createKickoffStorage,
  createKickoffStore,
  createServiceClient,
  createUserClient
} from '../_shared/atlas-kickoff-adapters.ts';
import { retryKickoffRun } from '../_shared/atlas-kickoff-worker.ts';
import { getServerSecret } from '../_shared/server-secret-store.ts';

const U = KICKOFF_PROJECT_URL;
const K = 'sb_publishable_wicVjdsduxa5FAnRW9k0Lw_HxtBW72d';
const WORKER_URL = `${U}/functions/v1/atlas-project-kickoff`;
const VERSION = 1;
const MAX_BODY_BYTES = 32 * 1024;

const ALLOWED_ORIGINS = new Set(['https://atlasenterprisesuite.com', 'https://www.atlasenterprisesuite.com', 'http://localhost:5173', 'http://127.0.0.1:5173', U]);
const PROJECT_TYPE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const RUN_STATUSES = new Set(['pending', 'running', 'done', 'failed']);

function cors(req: Request) { const o = req.headers.get('origin') || ''; return o && ALLOWED_ORIGINS.has(o) ? { 'access-control-allow-origin': o, 'access-control-allow-headers': 'authorization,content-type,apikey,x-atlas-org-id', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'vary': 'Origin' } : {}; }
function headers(req: Request, extra: Record<string, string> = {}) { return { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', ...cors(req), ...extra }; }
function json(req: Request, data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: headers(req, { 'content-type': 'application/json; charset=utf-8' }) }); }
function fail(code: string, status = 400) { return Object.assign(new Error(code), { code, status }); }
function bearer(req: Request) { const raw = req.headers.get('authorization') || ''; if (!/^Bearer\s+\S+$/i.test(raw)) throw fail('authentication_required', 401); return raw; }
function uuid(v: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v); }
function cleanText(v: unknown, max: number, required = false) { const x = String(v ?? '').trim().slice(0, max); if (required && !x) throw fail('required_field_missing', 422); return x; }
async function readJson(r: Response) { const text = await r.text(); try { return JSON.parse(text); } catch { return null; } }
async function request(path: string, authHeader: string, init: RequestInit = {}) { const h = new Headers({ 'apikey': K, 'authorization': authHeader, 'content-type': 'application/json', ...(init.headers || {}) }); const r = await fetch(`${U}${path}`, { ...init, headers: h, cache: 'no-store' }); return { r, data: await readJson(r) }; }

async function context(req: Request) {
  const auth = bearer(req);
  const userResp = await request('/auth/v1/user', auth);
  if (!userResp.r.ok || !userResp.data?.id) throw fail('authentication_required', 401);
  const userId = String(userResp.data.id);
  const memberResp = await request(`/rest/v1/organization_members?select=org_id,role,status&user_id=eq.${encodeURIComponent(userId)}&status=eq.active`, auth);
  if (!memberResp.r.ok) throw fail('identity_unavailable', 502);
  const rows = Array.isArray(memberResp.data) ? memberResp.data : [];
  if (!rows.length) throw fail('active_organization_required', 403);
  const requested = (req.headers.get('x-atlas-org-id') || '').trim();
  if (requested && !uuid(requested)) throw fail('invalid_organization_id', 400);
  const membership = requested ? rows.find((r: any) => String(r.org_id) === requested) : rows[0];
  if (!membership) throw fail('organization_membership_required', 403);
  return { auth, userId, orgId: String(membership.org_id), role: String(membership.role || '') };
}
async function permission(ctx: any, code: string) { const x = await request('/rest/v1/rpc/has_identity_permission', ctx.auth, { method: 'POST', body: JSON.stringify({ o: ctx.orgId, p: code }) }); return x.r.ok && x.data === true; }
async function requirePermission(ctx: any, code: string) { if (!(await permission(ctx, code))) throw fail('permission_denied', 403); }

type Ctx = { auth: string; userId: string; orgId: string; role: string };

async function audit(sb: any, ctx: Ctx, action: string, recordId: string | null, data: Record<string, unknown>) {
  if (!sb) return;
  try {
    await sb.from('audit_logs').insert({
      org_id: ctx.orgId,
      user_id: ctx.userId,
      action,
      table_name: 'atlas_kickoff_template_sets',
      record_id: recordId,
      new_data: { ...data, actor: ctx.userId }
    });
  } catch {
    // Audit is best-effort.
  }
}

function validSubfolder(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('/');
  const cleaned: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') throw fail('invalid_target_subfolder', 422);
    const safe = sanitizeFileName(part);
    if (!safe || safe === 'archivo') throw fail('invalid_target_subfolder', 422);
    cleaned.push(safe);
  }
  return cleaned.join('/');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(req) });
  try {
    if (req.method !== 'POST') return json(req, { ok: false, error: 'method_not_allowed' }, 405);
    const length = Number(req.headers.get('content-length') || '0');
    if (length > MAX_BODY_BYTES) throw fail('payload_too_large', 413);
    const body = await req.json().catch(() => { throw fail('invalid_json', 400); });
    const operation = String(body?.operation || '');
    const ctx = await context(req);
    const client = createUserClient(U, ctx.auth);
    const serviceClient = createServiceClient();

    if (operation === 'list_sets') {
      await requirePermission(ctx, 'kickoff.read');
      const { data, error } = await client
        .from('atlas_kickoff_template_sets')
        .select('*')
        .eq('org_id', ctx.orgId)
        .order('project_type', { ascending: true })
        .order('name', { ascending: true });
      if (error) throw fail('template_sets_unavailable', 502);
      return json(req, { ok: true, sets: Array.isArray(data) ? data : [] });
    }

    if (operation === 'create_set') {
      await requirePermission(ctx, 'kickoff.manage');
      const name = cleanText(body?.name, 120, true);
      const projectType = cleanText(body?.project_type || 'general', 40);
      if (!PROJECT_TYPE_PATTERN.test(projectType)) throw fail('invalid_project_type', 422);
      const destination = cleanText(body?.destination || 'atlas_storage', 20);
      if (destination === 'drive') throw fail('drive_destination_not_implemented', 422);
      if (destination !== 'atlas_storage') throw fail('invalid_destination', 422);
      const isDefault = body?.is_default === true;
      if (isDefault) {
        await client
          .from('atlas_kickoff_template_sets')
          .update({ is_default: false })
          .eq('org_id', ctx.orgId)
          .eq('project_type', projectType)
          .eq('is_default', true);
      }
      const { data, error } = await client
        .from('atlas_kickoff_template_sets')
        .insert({
          org_id: ctx.orgId,
          name,
          project_type: projectType,
          is_default: isDefault,
          is_active: true,
          destination: 'atlas_storage',
          version: 1,
          created_by: ctx.userId
        })
        .select('*')
        .single();
      if (error || !data) throw fail('template_set_create_failed', 422);
      await audit(serviceClient, ctx, 'kickoff.template_set.changed', String((data as any).id), { change: 'create_set', project_type: projectType });
      return json(req, { ok: true, set: data }, 201);
    }

    if (operation === 'update_set') {
      await requirePermission(ctx, 'kickoff.manage');
      const id = cleanText(body?.id, 40, true);
      if (!uuid(id)) throw fail('invalid_set_id', 400);
      const existing = await client
        .from('atlas_kickoff_template_sets')
        .select('*')
        .eq('id', id)
        .eq('org_id', ctx.orgId)
        .maybeSingle();
      if (existing.error || !existing.data) throw fail('template_set_not_found', 404);
      const patch: Record<string, unknown> = {};
      if (body?.name !== undefined) patch.name = cleanText(body.name, 120, true);
      if (body?.is_active !== undefined) patch.is_active = body.is_active === true;
      if (body?.project_type !== undefined) {
        const projectType = cleanText(body.project_type, 40);
        if (!PROJECT_TYPE_PATTERN.test(projectType)) throw fail('invalid_project_type', 422);
        patch.project_type = projectType;
      }
      if (body?.is_default === true) {
        patch.is_default = true;
        const type = String(patch.project_type ?? (existing.data as any).project_type);
        await client
          .from('atlas_kickoff_template_sets')
          .update({ is_default: false })
          .eq('org_id', ctx.orgId)
          .eq('project_type', type)
          .eq('is_default', true)
          .neq('id', id);
      } else if (body?.is_default === false) {
        patch.is_default = false;
      }
      if (!Object.keys(patch).length) throw fail('nothing_to_update', 422);
      const { data, error } = await client
        .from('atlas_kickoff_template_sets')
        .update(patch)
        .eq('id', id)
        .eq('org_id', ctx.orgId)
        .select('*')
        .single();
      if (error || !data) throw fail('template_set_update_failed', 422);
      await audit(serviceClient, ctx, 'kickoff.template_set.changed', id, { change: 'update_set', patch: Object.keys(patch) });
      return json(req, { ok: true, set: data });
    }

    if (operation === 'list_templates') {
      await requirePermission(ctx, 'kickoff.read');
      const setId = cleanText(body?.set_id, 40, true);
      if (!uuid(setId)) throw fail('invalid_set_id', 400);
      const setRow = await client
        .from('atlas_kickoff_template_sets')
        .select('id')
        .eq('id', setId)
        .eq('org_id', ctx.orgId)
        .maybeSingle();
      if (setRow.error || !setRow.data) throw fail('template_set_not_found', 404);
      const { data, error } = await client
        .from('atlas_kickoff_templates')
        .select('*')
        .eq('set_id', setId)
        .eq('org_id', ctx.orgId)
        .order('sort_order', { ascending: true });
      if (error) throw fail('templates_unavailable', 502);
      return json(req, { ok: true, templates: Array.isArray(data) ? data : [] });
    }

    if (operation === 'create_template') {
      await requirePermission(ctx, 'kickoff.manage');
      const setId = cleanText(body?.set_id, 40, true);
      if (!uuid(setId)) throw fail('invalid_set_id', 400);
      if (body?.source === 'drive') throw fail('drive_destination_not_implemented', 422);
      const setRow = await client
        .from('atlas_kickoff_template_sets')
        .select('*')
        .eq('id', setId)
        .eq('org_id', ctx.orgId)
        .maybeSingle();
      if (setRow.error || !setRow.data) throw fail('template_set_not_found', 404);
      const storagePath = cleanText(body?.storage_path, 500, true);
      if (!storagePath.startsWith(`${ctx.orgId}/templates/`) || storagePath.includes('..')) {
        throw fail('invalid_storage_path', 422);
      }
      const targetName = cleanText(body?.target_name, 200, true);
      try {
        resolveTargetName({ target_name: targetName }, { projectName: 'Test', date: '2026-01-01' });
      } catch {
        throw fail('invalid_template_name', 422);
      }
      const targetSubfolder = body?.target_subfolder ? validSubfolder(String(body.target_subfolder)) : null;
      const sortOrder = body?.sort_order === undefined ? 0 : Number(body.sort_order);
      if (!Number.isInteger(sortOrder) || sortOrder < 0) throw fail('invalid_sort_order', 422);
      const counted = await client
        .from('atlas_kickoff_templates')
        .select('id', { count: 'exact', head: true })
        .eq('set_id', setId);
      const templateCount = Number(counted.count ?? 0);
      if (templateCount >= KICKOFF_LIMITS.MAX_TEMPLATES_PER_SET) throw fail('template_limit_exceeded', 409);
      const { data, error } = await client
        .from('atlas_kickoff_templates')
        .insert({
          set_id: setId,
          org_id: ctx.orgId,
          source: 'atlas_storage',
          storage_path: storagePath,
          drive_file_id: null,
          target_subfolder: targetSubfolder,
          target_name: targetName,
          sort_order: sortOrder,
          version: Number((setRow.data as any).version || 1),
          created_by: ctx.userId
        })
        .select('*')
        .single();
      if (error || !data) throw fail('template_create_failed', 422);
      await audit(serviceClient, ctx, 'kickoff.template_set.changed', setId, { change: 'create_template', template_id: String((data as any).id) });
      return json(req, { ok: true, template: data }, 201);
    }

    if (operation === 'delete_template') {
      await requirePermission(ctx, 'kickoff.manage');
      const id = cleanText(body?.id, 40, true);
      if (!uuid(id)) throw fail('invalid_template_id', 400);
      const { error } = await client
        .from('atlas_kickoff_templates')
        .delete()
        .eq('id', id)
        .eq('org_id', ctx.orgId);
      if (error) throw fail('template_delete_failed', 422);
      await audit(serviceClient, ctx, 'kickoff.template_set.changed', null, { change: 'delete_template', template_id: id });
      return json(req, { ok: true, deleted: true });
    }

    if (operation === 'list_runs') {
      await requirePermission(ctx, 'kickoff.read');
      const limit = Math.min(50, Math.max(1, Number(body?.limit || 20) || 20));
      let query = client
        .from('atlas_kickoff_runs')
        .select('*')
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (body?.project_id) {
        const projectId = cleanText(body.project_id, 40);
        if (!uuid(projectId)) throw fail('invalid_project_id', 400);
        query = query.eq('project_id', projectId);
      }
      if (body?.status) {
        const status = cleanText(body.status, 20);
        if (!RUN_STATUSES.has(status)) throw fail('invalid_status', 422);
        query = query.eq('status', status);
      }
      const { data, error } = await query;
      if (error) throw fail('runs_unavailable', 502);
      return json(req, { ok: true, runs: Array.isArray(data) ? data : [] });
    }

    if (operation === 'get_run') {
      await requirePermission(ctx, 'kickoff.read');
      const runId = cleanText(body?.run_id, 40, true);
      if (!uuid(runId)) throw fail('invalid_run_id', 400);
      const runRow = await client
        .from('atlas_kickoff_runs')
        .select('*')
        .eq('id', runId)
        .eq('org_id', ctx.orgId)
        .maybeSingle();
      if (runRow.error || !runRow.data) throw fail('run_not_found', 404);
      const itemsRow = await client
        .from('atlas_kickoff_run_items')
        .select('*')
        .eq('run_id', runId)
        .order('created_at', { ascending: true });
      const items = Array.isArray(itemsRow.data) ? itemsRow.data : [];
      const templateIds = [...new Set(items.map((i: any) => String(i.template_id)))];
      let names: Record<string, string> = {};
      if (templateIds.length) {
        const templatesRow = await client
          .from('atlas_kickoff_templates')
          .select('id,target_name')
          .in('id', templateIds);
        if (Array.isArray(templatesRow.data)) {
          for (const t of templatesRow.data as any[]) names[String(t.id)] = String(t.target_name);
        }
      }
      return json(req, {
        ok: true,
        run: runRow.data,
        items: items.map((i: any) => ({ ...i, template_name: names[String(i.template_id)] ?? null }))
      });
    }

    if (operation === 'retry_run') {
      await requirePermission(ctx, 'kickoff.manage');
      const runId = cleanText(body?.run_id, 40, true);
      if (!uuid(runId)) throw fail('invalid_run_id', 400);
      const runRow = await client
        .from('atlas_kickoff_runs')
        .select('id')
        .eq('id', runId)
        .eq('org_id', ctx.orgId)
        .maybeSingle();
      if (runRow.error || !runRow.data) throw fail('run_not_found', 404);
      if (!serviceClient) throw fail('kickoff_unavailable', 503);
      const store = createKickoffStore(serviceClient);
      const storage = createKickoffStorage(serviceClient);
      const retried = await retryKickoffRun({ store, storage }, runId);
      if (!retried.ok) throw fail(retried.error || 'run_not_retryable', 422);
      let invoked = false;
      try {
        const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
        const token = serviceKey
          ? await getServerSecret({ supabaseUrl: U, serviceRoleKey: serviceKey, name: 'atlas_kickoff_trigger_v1' })
          : null;
        if (token) {
          const invokedResp = await fetch(WORKER_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-atlas-kickoff-trigger': token },
            body: JSON.stringify({ operation: 'run', run_id: runId })
          });
          invoked = invokedResp.ok;
        }
      } catch {
        invoked = false;
      }
      return json(req, { ok: true, run_id: runId, reset_items: retried.resetItems ?? 0, invoked });
    }

    return json(req, { ok: false, error: 'invalid_operation' }, 400);
  } catch (error: any) {
    const code = String(error?.code || error?.message || 'internal_error');
    const status = Number(error?.status) || 500;
    return json(req, { ok: false, error: code }, status);
  }
});
