-- ATLAS Videos (atlas.videos.*) API key scope.
--
-- The atlas-videos Edge Function authenticates by ATLAS API key with the
-- videos.read scope. The scopes CHECK on atlas_api_keys lists every scope a
-- key may carry, so the new scope must be added here; without this migration
-- no key could ever carry videos.read and the namespace would be dead on
-- arrival.
--
-- videos.read maps to NO additional identity permission (see
-- ATLAS_API_KEY_SCOPE_PERMISSIONS in supabase/functions/_shared/atlas-api-keys.ts):
-- the underlying data permission is creator.read, which
-- packages/creator/permissions.ts grants to every active organization member,
-- so api_keys.manage — already required by the INSERT policy for any key —
-- is the effective creation gate. A key can only read what its creator could
-- read.
--
-- The INSERT policy and the guard_atlas_api_key_change() trigger hardcode
-- their scope groups (cloud.observability.read / cloud.resources.read /
-- cloud.project.read / cloud.domain.verify); videos.read is in neither group,
-- so no policy or trigger change is needed.
--
-- The scopes CHECK is unnamed in 20261128090000_atlas_api_keys.sql, so it is
-- dropped by matching its definition in pg_constraint instead of by name,
-- then re-added under the name it will carry from now on.

do $$
declare
  constraint_name text;
begin
  select conname into constraint_name
  from pg_constraint
  where conrelid = 'public.atlas_api_keys'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) ilike '%scopes <@ array%';
  if constraint_name is not null then
    execute format('alter table public.atlas_api_keys drop constraint %I', constraint_name);
  end if;
end $$;

alter table public.atlas_api_keys
  add constraint atlas_api_keys_scopes_check
  check (scopes <@ array['cloud.resources.read', 'cloud.observability.read', 'cloud.project.read', 'cloud.domain.verify', 'videos.read']::text[]);
