// ATLAS project kick-off automation — Supabase adapters (Deno only).
// Adapts the supabase-js client to the runtime-independent ports defined
// in atlas-kickoff-worker.ts. Imported only by Edge Function entrypoints,
// never by Vitest. The service-role client is used only by the worker and
// the admin retry path; browser and session paths go through RLS with the
// caller's JWT.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  KICKOFF_LIMITS,
  resolveTemplateSet,
  type KickoffRunItemRow,
  type KickoffRunRow,
  type KickoffTemplate,
  type KickoffTemplateSet
} from './atlas-kickoff.ts';
import type { KickoffStoragePort, KickoffStore } from './atlas-kickoff-worker.ts';

export const KICKOFF_PROJECT_URL = 'https://ggmanzcgtlrvqfoccgsh.supabase.co';

export function createServiceClient(): SupabaseClient | null {
  const url = Deno.env.get('SUPABASE_URL')?.trim() || KICKOFF_PROJECT_URL;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  if (!key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function createUserClient(supabaseUrl: string, authHeader: string): SupabaseClient {
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim()
    || Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')?.trim()
    || 'sb_publishable_wicVjdsduxa5FAnRW9k0Lw_HxtBW72d';
  return createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } }
  });
}

function rowOf<T>(data: unknown): T | null {
  if (!data) return null;
  return (Array.isArray(data) ? data[0] : data) as T;
}

function stuckCutoffIso(now: Date): string {
  return new Date(now.getTime() - KICKOFF_LIMITS.STUCK_RUNNING_MINUTES * 60 * 1000).toISOString();
}

async function fetchRun(sb: SupabaseClient, runId: string): Promise<KickoffRunRow | null> {
  const { data, error } = await sb.from('atlas_kickoff_runs').select('*').eq('id', runId).maybeSingle();
  if (error) return null;
  return rowOf<KickoffRunRow>(data);
}

export function createKickoffStore(sb: SupabaseClient): KickoffStore {
  return {
    async getRun(runId: string): Promise<KickoffRunRow | null> {
      return fetchRun(sb, runId);
    },

    async getSet(setId: string): Promise<KickoffTemplateSet | null> {
      const { data, error } = await sb.from('atlas_kickoff_template_sets').select('*').eq('id', setId).maybeSingle();
      if (error) return null;
      return rowOf<KickoffTemplateSet>(data);
    },

    async resolveSet(orgId: string, projectType: string): Promise<KickoffTemplateSet | null> {
      const { data, error } = await sb
        .from('atlas_kickoff_template_sets')
        .select('*')
        .eq('org_id', orgId)
        .eq('is_active', true)
        .limit(100);
      if (error || !Array.isArray(data)) return null;
      return resolveTemplateSet(data as KickoffTemplateSet[], projectType);
    },

    async listTemplates(setId: string, version: number): Promise<KickoffTemplate[]> {
      const { data, error } = await sb
        .from('atlas_kickoff_templates')
        .select('*')
        .eq('set_id', setId)
        .eq('version', version)
        .order('sort_order', { ascending: true });
      if (error || !Array.isArray(data)) return [];
      return data as KickoffTemplate[];
    },

    async listItems(runId: string): Promise<KickoffRunItemRow[]> {
      const { data, error } = await sb
        .from('atlas_kickoff_run_items')
        .select('*')
        .eq('run_id', runId)
        .order('created_at', { ascending: true });
      if (error || !Array.isArray(data)) return [];
      return data as KickoffRunItemRow[];
    },

    async createItems(runId: string, templates: KickoffTemplate[]): Promise<KickoffRunItemRow[]> {
      const { data, error } = await sb
        .from('atlas_kickoff_run_items')
        .insert(templates.map((t) => ({ run_id: runId, template_id: t.id, status: 'pending' })))
        .select('*');
      if (error || !Array.isArray(data)) return [];
      return data as KickoffRunItemRow[];
    },

    async claimRun(runId: string, now: Date): Promise<KickoffRunRow | null> {
      const current = await fetchRun(sb, runId);
      if (!current) return null;
      const stuck = current.status === 'running'
        && !!current.updated_at
        && new Date(current.updated_at).getTime() <= new Date(stuckCutoffIso(now)).getTime();
      if (current.status !== 'pending' && !stuck) return null;
      const { data, error } = await sb
        .from('atlas_kickoff_runs')
        .update({
          status: 'running',
          started_at: now.toISOString(),
          attempts: current.attempts + 1,
          updated_at: now.toISOString()
        })
        .eq('id', runId)
        .in('status', ['pending', 'running'])
        .select('*')
        .maybeSingle();
      if (error) return null;
      return rowOf<KickoffRunRow>(data);
    },

    async updateRun(runId: string, patch: Partial<KickoffRunRow>): Promise<void> {
      await sb
        .from('atlas_kickoff_runs')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', runId);
    },

    async updateItem(itemId: string, patch: Partial<KickoffRunItemRow>): Promise<void> {
      await sb
        .from('atlas_kickoff_run_items')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', itemId);
    },

    async insertAudit(action: string, run: KickoffRunRow, data: Record<string, unknown>): Promise<void> {
      await sb.from('audit_logs').insert({
        org_id: run.org_id,
        user_id: null,
        action,
        table_name: 'atlas_kickoff_runs',
        record_id: run.id,
        new_data: data
      });
    },

    async listDueRuns(limit: number, now: Date): Promise<KickoffRunRow[]> {
      const { data, error } = await sb
        .from('atlas_kickoff_runs')
        .select('*')
        .in('status', ['pending', 'running'])
        .order('created_at', { ascending: true })
        .limit(Math.max(limit * 2, limit));
      if (error || !Array.isArray(data)) return [];
      const cutoff = new Date(stuckCutoffIso(now)).getTime();
      return (data as KickoffRunRow[])
        .filter((r) => {
          if (r.status === 'pending') return !r.next_attempt_at || new Date(r.next_attempt_at).getTime() <= now.getTime();
          if (r.status === 'running') return !!r.updated_at && new Date(r.updated_at).getTime() <= cutoff;
          return false;
        })
        .slice(0, limit);
    },

    async resetFailedItems(runId: string): Promise<number> {
      const { data, error } = await sb
        .from('atlas_kickoff_run_items')
        .update({ status: 'pending', error: null, error_code: null, next_attempt_at: null, updated_at: new Date().toISOString() })
        .eq('run_id', runId)
        .eq('status', 'failed')
        .select('id');
      if (error || !Array.isArray(data)) return 0;
      return data.length;
    }
  };
}

export function createKickoffStorage(sb: SupabaseClient): KickoffStoragePort {
  const bucket = KICKOFF_LIMITS.KICKOFF_BUCKET;
  return {
    async ensureBucket(): Promise<void> {
      const { data } = await sb.storage.getBucket(bucket);
      if (data) return;
      const { error } = await sb.storage.createBucket(bucket, { public: false });
      if (error && !String(error.message || '').toLowerCase().includes('already')) {
        throw new Error('kickoff_bucket_unavailable');
      }
    },

    async copyObject(sourcePath: string, destPath: string) {
      const { error } = await sb.storage.from(bucket).copy(sourcePath, destPath);
      if (!error) return { ok: true as const };
      const message = String(error.message || 'storage copy failed');
      if (/not found|404/i.test(message)) return { ok: false as const, error: message, code: 'not_found' };
      return { ok: false as const, error: message, code: 'storage_copy_failed' };
    },

    async downloadObject(path: string) {
      const { data, error } = await sb.storage.from(bucket).download(path);
      if (error || !data) return { ok: false as const, error: String(error?.message || 'download failed') };
      return { ok: true as const, bytes: new Uint8Array(await data.arrayBuffer()), contentType: data.type || null };
    },

    async uploadObject(path: string, bytes: Uint8Array, contentType: string | null) {
      const { error } = await sb.storage.from(bucket).upload(path, bytes, {
        contentType: contentType || 'application/octet-stream',
        upsert: false
      });
      if (!error) return { ok: true as const };
      // A previous partial attempt may already have written the file.
      if (/already exists|duplicate/i.test(String(error.message || ''))) return { ok: true as const };
      return { ok: false as const, error: String(error.message || 'upload failed') };
    },

    async listObjects(prefix: string): Promise<string[]> {
      const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 100 });
      if (error || !Array.isArray(data)) return [];
      return data
        .filter((entry: { id?: string | null; name?: string }) => entry.id !== null && entry.name)
        .map((entry: { name: string }) => `${prefix}${entry.name}`);
    }
  };
}

/** Validate the internal trigger token through the security-definer RPC. */
export async function validateInternalTrigger(sb: SupabaseClient, token: string): Promise<boolean> {
  if (!token) return false;
  const { data, error } = await sb.rpc('validate_atlas_kickoff_trigger', { p_token: token });
  return !error && data === true;
}
