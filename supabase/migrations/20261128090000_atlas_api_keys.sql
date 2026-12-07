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
--
-- PR #1169 (GitHub Advanced Security, discussion r4832551068) — scope
-- stuffing / lifecycle tampering via direct PostgREST:
--   * INSERT now requires the has_identity_permission code each requested
--     scope maps to (cloud.observability.read -> observability.read AND
--     incidents.read; cloud.resources.read / cloud.project.read /
--     cloud.domain.verify -> projects.read), not just api_keys.manage.
--   * authenticated may UPDATE only revoked_at (column-level grant). Scopes
--     and expiry can no longer be changed through direct PostgREST at all;
--     the only write path for a key after creation is the atlas-api-keys
--     Edge Function revoke, which sets revoked_at only.
--   * RLS policies cannot compare OLD and NEW rows, so the old-vs-new rules
--     live in the guard_atlas_api_key_change() BEFORE UPDATE trigger, which
--     binds every role including service_role (which bypasses RLS):
--     scopes may change only if the caller holds the permissions the new
--     scopes map to; revoked_at may only go NULL -> non-NULL (no
--     un-revoke); expires_at may only stay the same or move earlier —
--     removing it or pushing it out is an extension and is rejected.
--   * Deliberate consequence of enforcing the scope rules in the trigger
--     rather than in the UPDATE policy WITH CHECK: revoking a key stays
--     available to any api_keys.manage holder, even if their permission
--     envelope no longer covers the key's existing scopes. Putting the
--     scope gate in WITH CHECK would block that revoke, because WITH CHECK
--     sees only the new row (scopes unchanged on a revoke) and cannot tell
--     a revoke apart from a scope change.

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

-- Scope gating (PR #1169): a key may only carry scopes the creator's own
-- permissions cover. Scope -> permission mapping is the same as
-- ATLAS_API_KEY_SCOPE_PERMISSIONS in supabase/functions/_shared/atlas-api-keys.ts.
drop policy if exists atlas_api_keys_insert on public.atlas_api_keys;
create policy atlas_api_keys_insert
on public.atlas_api_keys
for insert to authenticated
with check (
  public.has_identity_permission(org_id, 'api_keys.manage')
  and (
    not ('cloud.observability.read' = any (scopes))
    or (
      public.has_identity_permission(org_id, 'observability.read')
      and public.has_identity_permission(org_id, 'incidents.read')
    )
  )
  and (
    not (scopes && array['cloud.resources.read', 'cloud.project.read', 'cloud.domain.verify']::text[])
    or public.has_identity_permission(org_id, 'projects.read')
  )
);

-- UPDATE policy: USING/WITH CHECK require api_keys.manage only. The
-- scope-change and lifecycle-transition rules are enforced by the
-- guard_atlas_api_key_change() trigger below (a policy WITH CHECK sees only
-- the new row, so it cannot tell a revoke — scopes unchanged — from a scope
-- change, and cannot compare OLD vs NEW revoked_at/expires_at). The
-- column-level grant underneath narrows direct PostgREST updates to
-- revoked_at regardless of this policy.
drop policy if exists atlas_api_keys_update on public.atlas_api_keys;
create policy atlas_api_keys_update
on public.atlas_api_keys
for update to authenticated
using (public.has_identity_permission(org_id, 'api_keys.manage'))
with check (public.has_identity_permission(org_id, 'api_keys.manage'));

-- Old-vs-new transition rules (PR #1169). A BEFORE UPDATE trigger is the
-- only place these can live: RLS policies have no OLD/NEW. The trigger binds
-- every role, including service_role, which bypasses RLS — no legitimate
-- flow changes scopes or extends expiry through service_role (the only
-- writes in the codebase are create + revoke through the atlas-api-keys
-- Edge Function with the caller's session JWT).
create or replace function public.guard_atlas_api_key_change()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  -- Scopes may change only if the caller holds the permissions the NEW
  -- scopes map to (same mapping as the INSERT policy above). Fails closed:
  -- has_identity_permission returns false without a caller identity, so a
  -- service_role attempt to widen scopes is rejected too.
  if old.scopes is distinct from new.scopes then
    if 'cloud.observability.read' = any (new.scopes) and not (
      public.has_identity_permission(new.org_id, 'observability.read')
      and public.has_identity_permission(new.org_id, 'incidents.read')
    ) then
      raise exception 'observability.read and incidents.read required for cloud.observability.read scope';
    end if;
    if new.scopes && array['cloud.resources.read', 'cloud.project.read', 'cloud.domain.verify']::text[]
      and not public.has_identity_permission(new.org_id, 'projects.read') then
      raise exception 'projects.read required for cloud resource/project/domain scopes';
    end if;
  end if;

  -- Revocation is one-way: revoked_at may only go from NULL to non-NULL.
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'API keys cannot be un-revoked';
  end if;

  -- Expiry may only stay the same or move earlier. Removing it (NULL) or
  -- pushing it out is an extension and is rejected. NULL on the old row
  -- means "no expiry", so setting a finite expiry from NULL is a
  -- shortening and is allowed.
  if old.expires_at is not null
    and (new.expires_at is null or new.expires_at > old.expires_at) then
    raise exception 'API key expiry cannot be extended';
  end if;

  return new;
end;
$function$;

drop trigger if exists atlas_api_keys_guard on public.atlas_api_keys;
create trigger atlas_api_keys_guard
before update on public.atlas_api_keys
for each row execute function public.guard_atlas_api_key_change();

-- No delete policy: keys are revoked (revoked_at), never deleted.
revoke delete on public.atlas_api_keys from authenticated;
-- Direct PostgREST updates are limited to revoking a key. Scopes and expiry
-- cannot be changed through the authenticated role at all; the only other
-- write path is the atlas-api-keys Edge Function, which inserts (create)
-- or sets revoked_at (revoke) with the caller's session JWT.
revoke update on public.atlas_api_keys from authenticated;
grant select, insert on public.atlas_api_keys to authenticated;
grant update (revoked_at) on public.atlas_api_keys to authenticated;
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
