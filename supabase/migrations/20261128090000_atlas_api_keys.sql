-- ATLAS Cloud API keys (read-only) + least-privilege PostgREST role for MCP reads.
--
-- VERIFY LIVE BEFORE APPLYING (project atlas-core): the definition of
-- public.has_identity_permission and the base tables (projects,
-- atlas_module_registry, organization_members, organizations) live outside
-- this repo. Seed the permission codes `api_keys.read` / `api_keys.manage`
-- in the live permission model first — until then every policy below denies
-- access (fail closed). Configure the pepper in Supabase Vault
-- (`atlas_api_key_pepper`, read via atlas_get_server_secret) and the
-- Supabase JWT secret in Vault (`atlas_supabase_jwt_secret`) or as the
-- SUPABASE_JWT_SECRET environment secret; the MCP Edge Function mints
-- short-lived JWTs for the reader role from it.
--
-- Security: the key secret is NEVER stored (only its HMAC-SHA-256 with the
-- server pepper, in key_hash). The service_role key is used only for the
-- single-row key lookup by prefix; all business reads run as
-- atlas_api_key_reader, scoped by the org_id claim in the minted JWT.
-- Idempotent where possible: IF NOT EXISTS, conditional grants/policies.

create table if not exists public.atlas_api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  key_prefix text not null unique check (key_prefix ~ '^atk_live_[A-Za-z0-9]{8}$'),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  key_last_four text not null check (length(key_last_four) = 4),
  scopes text[] not null default '{}'::text[],
  name text not null check (length(trim(name)) between 1 and 160),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (scopes <@ array['cloud.resources.read', 'cloud.observability.read', 'cloud.project.read', 'cloud.domain.verify']::text[]),
  check (cardinality(scopes) > 0)
);

create index if not exists atlas_api_keys_org_created_idx
  on public.atlas_api_keys (org_id, created_at desc);

alter table public.atlas_api_keys enable row level security;

drop policy if exists atlas_api_keys_read on public.atlas_api_keys;
create policy atlas_api_keys_read
on public.atlas_api_keys
for select to authenticated
using (
  public.has_identity_permission(org_id, 'api_keys.read')
  or public.has_identity_permission(org_id, 'api_keys.manage')
);

drop policy if exists atlas_api_keys_insert on public.atlas_api_keys;
create policy atlas_api_keys_insert
on public.atlas_api_keys
for insert to authenticated
with check (public.has_identity_permission(org_id, 'api_keys.manage'));

drop policy if exists atlas_api_keys_update on public.atlas_api_keys;
create policy atlas_api_keys_update
on public.atlas_api_keys
for update to authenticated
using (public.has_identity_permission(org_id, 'api_keys.manage'))
with check (public.has_identity_permission(org_id, 'api_keys.manage'));

-- No delete policy: keys are revoked (revoked_at), never deleted.
revoke delete on public.atlas_api_keys from authenticated;
grant select, insert, update on public.atlas_api_keys to authenticated;
grant all on public.atlas_api_keys to service_role;

-- Least-privilege PostgREST role for API-key business reads (P0).
-- NOLOGIN: it only ever acts through a JWT minted by the Edge Function.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'atlas_api_key_reader') then
    create role atlas_api_key_reader nologin;
  end if;
end $$;

-- SELECT on the business tables the Cloud read operations touch. Tables that
-- do not exist (yet) in the live schema are skipped; the MCP tools fail
-- closed (storage_unavailable) until the live schema is confirmed.
do $$
declare
  t text;
begin
  for t in select unnest(array[
    'projects',
    'atlas_module_registry',
    'project_tasks',
    'project_milestones',
    'atlas_incidents',
    'atlas_trace_spans',
    'atlas_operational_metrics',
    'atlas_runtime_verification_runs'
  ]) loop
    if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = t) then
      execute format('grant select on public.%I to atlas_api_key_reader', t);
    end if;
  end loop;
end $$;

-- Org isolation for the reader role at the database layer: every row the role
-- can read must belong to the org carried in the minted JWT's org_id claim.
-- Tables without an org_id column are skipped (no access for the role).
do $$
declare
  t text;
  policy_name text;
begin
  for t in select unnest(array[
    'projects',
    'atlas_module_registry',
    'project_tasks',
    'project_milestones',
    'atlas_incidents',
    'atlas_trace_spans',
    'atlas_operational_metrics',
    'atlas_runtime_verification_runs'
  ]) loop
    if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = t)
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'org_id') then
      policy_name := 'atlas_api_keys_reader_' || t;
      execute format('drop policy if exists %I on public.%I', policy_name, t);
      execute format(
        'create policy %I on public.%I for select to atlas_api_key_reader using (org_id = (current_setting(%L, true)::jsonb ->> %L)::uuid)',
        policy_name, t, 'request.jwt.claims', 'org_id'
      );
    end if;
  end loop;
end $$;
