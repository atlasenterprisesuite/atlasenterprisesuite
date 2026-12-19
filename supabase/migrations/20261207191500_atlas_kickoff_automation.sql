-- ATLAS project kick-off automation, phase 1 (ATLAS Storage destination).
-- When a project is created, a durable run is enqueued and the
-- atlas-project-kickoff worker copies the organization's default template
-- set into the project folder (<org_id>/<project_id>/) in the private
-- `atlas-kickoff` bucket. Google Drive is phase 2: the destination value
-- `drive` is defined but no Drive code exists in this phase; the worker
-- rejects it with drive_destination_not_implemented.
--
-- PENDING LIVE VERIFICATION (do not skip before applying):
-- `projects`, `organization_members`, `organizations`, `audit_logs` and
-- `has_identity_permission` have no CREATE TABLE / CREATE FUNCTION in this
-- repo; their live definitions must be inspected in Supabase atlas-core
-- first. The project_type column below is added defensively (only if the
-- table and the missing column exist); project creation does not depend on
-- it (atlas-observability falls back to an insert without the column).
-- `kickoff.manage` / `kickoff.read` must be seeded by this migration;
-- until then every kick-off policy denies access fail-closed.

-- 1. Permissions (same pattern as 20260906034500_google_workspace_integration.sql).
insert into public.identity_permissions (code, description)
values
  ('kickoff.manage', 'Configure kick-off template sets and retry kick-off runs for an organization.'),
  ('kickoff.read', 'View kick-off template sets and runs for an organization.')
on conflict (code) do update
set description = excluded.description;

insert into public.identity_role_permissions (role, permission_code)
values
  ('owner', 'kickoff.manage'),
  ('admin', 'kickoff.manage'),
  ('owner', 'kickoff.read'),
  ('admin', 'kickoff.read')
on conflict do nothing;

-- 2. Template sets: one default set per (org, project_type); version is
-- frozen into the run so edits never change a run in flight.
create table if not exists public.atlas_kickoff_template_sets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  project_type text not null default 'general' check (project_type ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  is_default boolean not null default false,
  is_active boolean not null default true,
  destination text not null default 'atlas_storage' check (destination in ('atlas_storage', 'drive')),
  version integer not null default 1 check (version >= 1),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint atlas_kickoff_template_sets_org_type_version_unique unique (org_id, project_type, version)
);

create table if not exists public.atlas_kickoff_templates (
  id uuid primary key default gen_random_uuid(),
  set_id uuid not null references public.atlas_kickoff_template_sets(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  source text not null default 'atlas_storage' check (source in ('atlas_storage', 'drive')),
  storage_path text check (storage_path is null or char_length(storage_path) between 1 and 500),
  drive_file_id text,
  target_subfolder text check (target_subfolder is null or char_length(target_subfolder) <= 200),
  target_name text not null check (char_length(target_name) between 1 and 200),
  sort_order integer not null default 0,
  version integer not null default 1 check (version >= 1),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint atlas_kickoff_templates_source_path_check check (
    (source = 'atlas_storage' and storage_path is not null and drive_file_id is null)
    or (source = 'drive' and drive_file_id is not null and storage_path is null)
  )
);

-- 3. Runs: the durable queue. One run per (project, project_type) via the
-- idempotency key; the set is resolved by the worker and frozen here.
-- project_id has no foreign key on purpose: `projects` has no DDL in this
-- repo (see PENDING LIVE VERIFICATION above).
create table if not exists public.atlas_kickoff_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  project_name text not null default '',
  project_type text not null default 'general',
  org_id uuid not null references public.organizations(id) on delete cascade,
  set_id uuid references public.atlas_kickoff_template_sets(id) on delete set null,
  set_version integer,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  idempotency_key text not null,
  destination_path text,
  error text,
  error_code text,
  skipped_reason text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint atlas_kickoff_runs_idempotency_key_unique unique (idempotency_key)
);

create table if not exists public.atlas_kickoff_run_items (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.atlas_kickoff_runs(id) on delete cascade,
  template_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'copied', 'failed', 'skipped')),
  result_path text,
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  error text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint atlas_kickoff_run_items_run_template_unique unique (run_id, template_id)
);

-- 4. project_type on projects (defensive; see PENDING LIVE VERIFICATION).
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'projects'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'project_type'
  ) then
    alter table public.projects add column project_type text not null default 'general';
  end if;
end
$$;

create unique index if not exists atlas_kickoff_template_sets_one_default_idx
  on public.atlas_kickoff_template_sets (org_id, project_type)
  where is_default;

create index if not exists atlas_kickoff_template_sets_org_type_idx
  on public.atlas_kickoff_template_sets (org_id, project_type, is_active);

create index if not exists atlas_kickoff_templates_set_version_idx
  on public.atlas_kickoff_templates (set_id, version, sort_order);

create index if not exists atlas_kickoff_runs_org_created_idx
  on public.atlas_kickoff_runs (org_id, created_at desc);

create index if not exists atlas_kickoff_runs_due_idx
  on public.atlas_kickoff_runs (status, next_attempt_at)
  where status in ('pending', 'running');

create index if not exists atlas_kickoff_runs_project_idx
  on public.atlas_kickoff_runs (project_id);

create index if not exists atlas_kickoff_run_items_run_idx
  on public.atlas_kickoff_run_items (run_id);

-- 5. updated_at maintenance (the worker also sets it explicitly).
create or replace function public.atlas_kickoff_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists atlas_kickoff_template_sets_touch on public.atlas_kickoff_template_sets;
create trigger atlas_kickoff_template_sets_touch
  before update on public.atlas_kickoff_template_sets
  for each row execute function public.atlas_kickoff_touch_updated_at();

drop trigger if exists atlas_kickoff_templates_touch on public.atlas_kickoff_templates;
create trigger atlas_kickoff_templates_touch
  before update on public.atlas_kickoff_templates
  for each row execute function public.atlas_kickoff_touch_updated_at();

drop trigger if exists atlas_kickoff_runs_touch on public.atlas_kickoff_runs;
create trigger atlas_kickoff_runs_touch
  before update on public.atlas_kickoff_runs
  for each row execute function public.atlas_kickoff_touch_updated_at();

drop trigger if exists atlas_kickoff_run_items_touch on public.atlas_kickoff_run_items;
create trigger atlas_kickoff_run_items_touch
  before update on public.atlas_kickoff_run_items
  for each row execute function public.atlas_kickoff_touch_updated_at();

-- 6. RLS: org isolation on every table. The worker uses service_role and
-- bypasses RLS; the browser and atlas-observability use the session JWT.
alter table public.atlas_kickoff_template_sets enable row level security;
alter table public.atlas_kickoff_templates enable row level security;
alter table public.atlas_kickoff_runs enable row level security;
alter table public.atlas_kickoff_run_items enable row level security;

revoke all on public.atlas_kickoff_template_sets from anon, authenticated;
revoke all on public.atlas_kickoff_templates from anon, authenticated;
revoke all on public.atlas_kickoff_runs from anon, authenticated;
revoke all on public.atlas_kickoff_run_items from anon, authenticated;
grant select, insert, update, delete on public.atlas_kickoff_template_sets to authenticated;
grant select, insert, update, delete on public.atlas_kickoff_templates to authenticated;
grant select, insert, update on public.atlas_kickoff_runs to authenticated;
grant select on public.atlas_kickoff_run_items to authenticated;
grant all on public.atlas_kickoff_template_sets to service_role;
grant all on public.atlas_kickoff_templates to service_role;
grant all on public.atlas_kickoff_runs to service_role;
grant all on public.atlas_kickoff_run_items to service_role;

-- Template sets and templates: read with kickoff.read, write with kickoff.manage.
drop policy if exists atlas_kickoff_template_sets_select on public.atlas_kickoff_template_sets;
create policy atlas_kickoff_template_sets_select
  on public.atlas_kickoff_template_sets
  for select
  to authenticated
  using (
    public.has_identity_permission(org_id, 'kickoff.read')
    or public.has_identity_permission(org_id, 'kickoff.manage')
  );

drop policy if exists atlas_kickoff_template_sets_write on public.atlas_kickoff_template_sets;
create policy atlas_kickoff_template_sets_write
  on public.atlas_kickoff_template_sets
  for all
  to authenticated
  using (public.has_identity_permission(org_id, 'kickoff.manage'))
  with check (public.has_identity_permission(org_id, 'kickoff.manage'));

drop policy if exists atlas_kickoff_templates_select on public.atlas_kickoff_templates;
create policy atlas_kickoff_templates_select
  on public.atlas_kickoff_templates
  for select
  to authenticated
  using (
    public.has_identity_permission(org_id, 'kickoff.read')
    or public.has_identity_permission(org_id, 'kickoff.manage')
  );

drop policy if exists atlas_kickoff_templates_write on public.atlas_kickoff_templates;
create policy atlas_kickoff_templates_write
  on public.atlas_kickoff_templates
  for all
  to authenticated
  using (public.has_identity_permission(org_id, 'kickoff.manage'))
  with check (public.has_identity_permission(org_id, 'kickoff.manage'));

-- Runs: read with kickoff.read/manage or projects.write (a project creator
-- can see the kick-off state of their own projects); insert with
-- projects.write (the enqueue path); update with kickoff.manage only, so a
-- creator can enqueue but cannot tamper with run state through PostgREST.
-- A duplicate enqueue therefore fails closed; the sweeper still processes
-- the original run.
drop policy if exists atlas_kickoff_runs_select on public.atlas_kickoff_runs;
create policy atlas_kickoff_runs_select
  on public.atlas_kickoff_runs
  for select
  to authenticated
  using (
    public.has_identity_permission(org_id, 'kickoff.read')
    or public.has_identity_permission(org_id, 'kickoff.manage')
    or public.has_identity_permission(org_id, 'projects.write')
  );

drop policy if exists atlas_kickoff_runs_insert on public.atlas_kickoff_runs;
create policy atlas_kickoff_runs_insert
  on public.atlas_kickoff_runs
  for insert
  to authenticated
  with check (public.has_identity_permission(org_id, 'projects.write'));

drop policy if exists atlas_kickoff_runs_update on public.atlas_kickoff_runs;
create policy atlas_kickoff_runs_update
  on public.atlas_kickoff_runs
  for update
  to authenticated
  using (public.has_identity_permission(org_id, 'kickoff.manage'))
  with check (public.has_identity_permission(org_id, 'kickoff.manage'));

-- Run items: only the worker writes them (service_role); readers use
-- kickoff.read/manage or projects.write.
drop policy if exists atlas_kickoff_run_items_select on public.atlas_kickoff_run_items;
create policy atlas_kickoff_run_items_select
  on public.atlas_kickoff_run_items
  for select
  to authenticated
  using (
    exists (
      select 1 from public.atlas_kickoff_runs r
      where r.id = atlas_kickoff_run_items.run_id
        and (
          public.has_identity_permission(r.org_id, 'kickoff.read')
          or public.has_identity_permission(r.org_id, 'kickoff.manage')
          or public.has_identity_permission(r.org_id, 'projects.write')
        )
    )
  );

-- 7. Internal trigger token for the worker (same pattern as
-- 20260919015000_crm_hubspot_resilience.sql). The sweeper and the admin
-- function authenticate to the worker with this token; it is never stored
-- in code or in the browser.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'atlas_kickoff_trigger_v1') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'atlas_kickoff_trigger_v1',
      'ATLAS project kick-off worker trigger'
    );
  end if;
end
$$;

create or replace function public.validate_atlas_kickoff_trigger(p_token text)
returns boolean
language sql
security definer
set search_path = public, vault, extensions, pg_catalog
as $$
  select coalesce(
    extensions.digest(convert_to(coalesce(p_token,''), 'UTF8'), 'sha256') =
    extensions.digest(
      convert_to(coalesce((
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'atlas_kickoff_trigger_v1'
        limit 1
      ), ''), 'UTF8'),
      'sha256'
    ),
    false
  );
$$;

revoke all on function public.validate_atlas_kickoff_trigger(text)
  from public, anon, authenticated;
grant execute on function public.validate_atlas_kickoff_trigger(text)
  to service_role;

-- 8. Sweeper: every minute, invoke the worker to process due runs
-- (pending with next_attempt_at <= now, or running stuck > 5 minutes).
-- The worker itself enforces the due/stuck rules; the cron is the trigger.
select cron.schedule(
  'atlas-kickoff-sweeper-v1',
  '* * * * *',
  $cron$
  select net.http_post(
    url := 'https://ggmanzcgtlrvqfoccgsh.supabase.co/functions/v1/atlas-project-kickoff',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-atlas-kickoff-trigger', (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'atlas_kickoff_trigger_v1'
        limit 1
      )
    ),
    body := jsonb_build_object('operation','sweep'),
    timeout_milliseconds := 120000
  ) as request_id;
  $cron$
);
