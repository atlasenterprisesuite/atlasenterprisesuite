// ATLAS project kick-off worker (phase 1, ATLAS Storage).
// Service function, not exposed to the browser. Authenticates either with
// the internal trigger token from the Vault (pg_cron sweeper, admin retry)
// or with an ATLAS session JWT that must hold projects.write in the run's
// organization. The sweep operation requires the internal token.
// Storage destination only; a Drive set is rejected by the worker core
// with drive_destination_not_implemented (phase 2).
import {
  KICKOFF_PROJECT_URL,
  createKickoffStorage,
  createKickoffStore,
  createServiceClient,
  validateInternalTrigger
} from '../_shared/atlas-kickoff-adapters.ts';
import { processKickoffRun, sweepDueKickoffRuns } from '../_shared/atlas-kickoff-worker.ts';

const U = KICKOFF_PROJECT_URL;
const K = 'sb_publishable_wicVjdsduxa5FAnRW9k0Lw_HxtBW72d';
const VERSION = 1;
const MAX_BODY_BYTES = 32 * 1024;
const SWEEP_LIMIT = 10;

const ALLOWED_ORIGINS = new Set(['https://atlasenterprisesuite.com', 'https://www.atlasenterprisesuite.com', 'http://localhost:5173', 'http://127.0.0.1:5173', U]);

function cors(req: Request) { const o = req.headers.get('origin') || ''; return o && ALLOWED_ORIGINS.has(o) ? { 'access-control-allow-origin': o, 'access-control-allow-headers': 'authorization,content-type,apikey,x-atlas-org-id,x-atlas-kickoff-trigger', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'vary': 'Origin' } : {}; }
function headers(req: Request, extra: Record<string, string> = {}) { return { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', ...cors(req), ...extra }; }
function json(req: Request, data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: headers(req, { 'content-type': 'application/json; charset=utf-8' }) }); }
function fail(code: string, status = 400) { return Object.assign(new Error(code), { code, status }); }
function bearer(req: Request) { const raw = req.headers.get('authorization') || ''; if (!/^Bearer\s+\S+$/i.test(raw)) throw fail('authentication_required', 401); return raw; }
function uuid(v: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v); }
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

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(req) });
  try {
    if (req.method !== 'POST') return json(req, { ok: false, error: 'method_not_allowed' }, 405);
    const length = Number(req.headers.get('content-length') || '0');
    if (length > MAX_BODY_BYTES) throw fail('payload_too_large', 413);
    const body = await req.json().catch(() => { throw fail('invalid_json', 400); });
    const operation = String(body?.operation || '');
    if (operation !== 'run' && operation !== 'sweep') throw fail('invalid_operation', 400);

    const serviceClient = createServiceClient();
    if (!serviceClient) throw fail('kickoff_unavailable', 503);

    const triggerToken = req.headers.get('x-atlas-kickoff-trigger') || '';
    const isInternal = triggerToken ? await validateInternalTrigger(serviceClient, triggerToken) : false;
    let ctx: { orgId: string } | null = null;
    if (!isInternal) {
      ctx = await context(req);
      await requirePermission(ctx, 'projects.write');
    }
    if (operation === 'sweep' && !isInternal) throw fail('permission_denied', 403);

    const store = createKickoffStore(serviceClient);
    const storage = createKickoffStorage(serviceClient);
    const deps = { store, storage };

    if (operation === 'sweep') {
      const result = await sweepDueKickoffRuns(deps, SWEEP_LIMIT);
      return json(req, { ok: true, service: 'atlas-project-kickoff', version: VERSION, ...result });
    }

    const runId = String(body?.run_id || '');
    if (!uuid(runId)) throw fail('invalid_run_id', 400);
    if (ctx) {
      const run = await store.getRun(runId);
      if (!run) throw fail('run_not_found', 404);
      if (run.org_id !== ctx.orgId) throw fail('permission_denied', 403);
    }
    const result = await processKickoffRun(deps, runId);
    return json(req, { ok: result.ok, service: 'atlas-project-kickoff', version: VERSION, ...result }, result.ok ? 200 : 422);
  } catch (error: any) {
    const code = String(error?.code || error?.message || 'internal_error');
    const status = Number(error?.status) || 500;
    return json(req, { ok: false, error: code }, status);
  }
});
