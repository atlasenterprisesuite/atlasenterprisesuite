-- For the existing disposable native Auth/PG17 Foundation runner only.
-- Prerequisites: original and incremental Analytics migrations replayed;
-- actor_a and actor_b are distinct, real, disposable Supabase Auth signups
-- whose signed JWTs and sessions have already been verified by the runner.
-- The SQL role/claims probe below tests database RLS, not JWT verification.
-- Invoke with psql -X -v ON_ERROR_STOP=1 -v isolated_lab=atlas777_native
-- -v actor_a=<uuid> -v actor_b=<uuid> -f this-file.
\set ON_ERROR_STOP on
begin;
select set_config('atlas.lab.guard', :'isolated_lab', true) as guard,
       set_config('atlas.lab.actor_a', :'actor_a', true) as actor_a,
       set_config('atlas.lab.actor_b', :'actor_b', true) as actor_b,
       set_config('atlas.lab.org_a', gen_random_uuid()::text, true) as org_a,
       set_config('atlas.lab.org_b', gen_random_uuid()::text, true) as org_b,
       set_config('atlas.lab.metric_a', gen_random_uuid()::text, true) as metric_a,
       set_config('atlas.lab.metric_b', gen_random_uuid()::text, true) as metric_b \gset

do $$
declare
  a uuid := current_setting('atlas.lab.actor_a')::uuid;
  b uuid := current_setting('atlas.lab.actor_b')::uuid;
  oa uuid := current_setting('atlas.lab.org_a')::uuid;
  ob uuid := current_setting('atlas.lab.org_b')::uuid;
  ma uuid := current_setting('atlas.lab.metric_a')::uuid;
  mb uuid := current_setting('atlas.lab.metric_b')::uuid;
begin
  if current_setting('atlas.lab.guard') <> 'atlas777_native'
     or current_setting('server_version_num')::int not between 170000 and 179999
     or a = b
     or to_regprocedure('public.has_identity_permission(uuid,text)') is null
     or to_regprocedure('auth.uid()') is null
     or not exists (select 1 from pg_class where oid = 'auth.users'::regclass
        and relrowsecurity and pg_get_userbyid(relowner) = 'supabase_auth_admin')
     or (select count(distinct user_id) from auth.sessions where user_id in (a,b)) <> 2
  then raise exception 'P0_ANALYTICS_AUTH_OR_LAB_PREREQUISITE'; end if;
  if (select count(*) from pg_constraint where conname in (
      'analytics_observations_org_metric_fkey','analytics_alert_rules_org_metric_fkey')
      and contype = 'f' and convalidated) <> 2
  then raise exception 'P0_ANALYTICS_TENANT_FK_NOT_VALIDATED'; end if;
  insert into public.organizations(id,name,created_by)
    values (oa,'ATLAS Analytics lab A',a),(ob,'ATLAS Analytics lab B',b);
  insert into public.organization_members(org_id,user_id,role,status)
    values (oa,a,'owner','active'),(ob,b,'owner','active');
  insert into public.analytics_metric_definitions(id,org_id,metric_key,name,category,description,unit,created_by)
    values (ma,oa,'lab','Lab A','test','Synthetic fixture','count',a),
           (mb,ob,'lab','Lab B','test','Synthetic fixture','count',b);
  insert into public.analytics_source_registry(org_id,source_key,module,route,source_kind,created_by)
    values (ob,'lab','test','/lab','demo',b);
  insert into public.analytics_dashboard_definitions(org_id,name,created_by,updated_by)
    values (ob,'Lab B',b,b);
  insert into public.analytics_observations(org_id,metric_id,period_start,period_end,numeric_value,evidence_scope,lineage,created_by)
    values (ob,mb,now()-interval '1 day',now(),1,'demo','{"fixture":true}',b);
  insert into public.analytics_alert_rules(org_id,metric_id,name,comparator,threshold,created_by,updated_by)
    values (ob,mb,'Lab B','gt',1,b,b);
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', :'actor_a', true) as sub,
       set_config('request.jwt.claims', json_build_object('sub',:'actor_a','role','authenticated')::text,true) as claims \gset

do $$
declare
  a uuid := current_setting('atlas.lab.actor_a')::uuid;
  oa uuid := current_setting('atlas.lab.org_a')::uuid;
  ob uuid := current_setting('atlas.lab.org_b')::uuid;
  ma uuid := current_setting('atlas.lab.metric_a')::uuid;
  mb uuid := current_setting('atlas.lab.metric_b')::uuid;
  observation uuid;
  alert uuid;
  t text;
  n bigint;
  rejected_constraint text;
begin
  if auth.uid() is distinct from a
     or not coalesce(public.has_identity_permission(oa,'analytics.manage'),false)
     or coalesce(public.has_identity_permission(ob,'analytics.manage'),false)
  then raise exception 'P0_ANALYTICS_RBAC_FIXTURE_INVALID'; end if;
  insert into public.analytics_source_registry(org_id,source_key,module,route,source_kind,created_by)
    values (oa,'lab','test','/lab','demo',a);
  insert into public.analytics_dashboard_definitions(org_id,name,created_by,updated_by)
    values (oa,'Lab A',a,a);
  insert into public.analytics_observations(org_id,metric_id,period_start,period_end,numeric_value,evidence_scope,lineage,created_by)
    values (oa,ma,now()-interval '1 day',now(),1,'demo','{"fixture":true}',a)
    returning id into observation;
  insert into public.analytics_alert_rules(org_id,metric_id,name,comparator,threshold,created_by,updated_by)
    values (oa,ma,'Lab A','gt',1,a,a) returning id into alert;
  foreach t in array array['analytics_source_registry','analytics_metric_definitions',
      'analytics_observations','analytics_dashboard_definitions','analytics_alert_rules']
  loop
    execute format('select count(*) from public.%I where org_id = $1',t) into n using oa;
    if n <> 1 then raise exception 'P0_ANALYTICS_OWN_ROW_MISSING_%',t; end if;
    execute format('select count(*) from public.%I where org_id = $1',t) into n using ob;
    if n <> 0 then raise exception 'P0_ANALYTICS_CROSS_TENANT_READ_%',t; end if;
  end loop;

  -- A user with manage permission for A cannot attach A data to B's metric.
  begin
    insert into public.analytics_observations(org_id,metric_id,period_start,period_end,numeric_value,evidence_scope,lineage,created_by)
      values (oa,mb,now()-interval '1 day',now(),1,'demo','{"fixture":true}',a);
    raise exception 'P0_ANALYTICS_CROSS_TENANT_OBSERVATION_INSERT';
  exception when foreign_key_violation then
    get stacked diagnostics rejected_constraint = constraint_name;
    if rejected_constraint <> 'analytics_observations_org_metric_fkey' then raise; end if;
  end;
  begin
    update public.analytics_observations set metric_id = mb where id = observation;
    raise exception 'P0_ANALYTICS_CROSS_TENANT_OBSERVATION_UPDATE';
  exception when foreign_key_violation then
    get stacked diagnostics rejected_constraint = constraint_name;
    if rejected_constraint <> 'analytics_observations_org_metric_fkey' then raise; end if;
  end;
  begin
    insert into public.analytics_alert_rules(org_id,metric_id,name,comparator,threshold,created_by,updated_by)
      values (oa,mb,'Cross tenant','gt',1,a,a);
    raise exception 'P0_ANALYTICS_CROSS_TENANT_ALERT_INSERT';
  exception when foreign_key_violation then
    get stacked diagnostics rejected_constraint = constraint_name;
    if rejected_constraint <> 'analytics_alert_rules_org_metric_fkey' then raise; end if;
  end;
  begin
    update public.analytics_alert_rules set metric_id = mb where id = alert;
    raise exception 'P0_ANALYTICS_CROSS_TENANT_ALERT_UPDATE';
  exception when foreign_key_violation then
    get stacked diagnostics rejected_constraint = constraint_name;
    if rejected_constraint <> 'analytics_alert_rules_org_metric_fkey' then raise; end if;
  end;
  begin
    insert into public.analytics_alert_rules(org_id,metric_id,name,comparator,threshold,created_by,updated_by)
      values (ob,mb,'Forbidden','gt',1,a,a);
    raise exception 'P0_ANALYTICS_RLS_CROSS_TENANT_WRITE';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Reverse identity: B sees only B.
select set_config('request.jwt.claim.sub', :'actor_b', true) as sub,
       set_config('request.jwt.claims', json_build_object('sub',:'actor_b','role','authenticated')::text,true) as claims \gset
do $$
declare t text; n bigint;
begin
  if auth.uid() is distinct from current_setting('atlas.lab.actor_b')::uuid
  then raise exception 'P0_ANALYTICS_WRONG_ACTOR_B'; end if;
  foreach t in array array['analytics_source_registry','analytics_metric_definitions',
      'analytics_observations','analytics_dashboard_definitions','analytics_alert_rules']
  loop
    execute format('select count(*) from public.%I where org_id = $1',t)
      into n using current_setting('atlas.lab.org_b')::uuid;
    if n <> 1 then raise exception 'P0_ANALYTICS_ACTOR_B_OWN_ROW_%',t; end if;
    execute format('select count(*) from public.%I where org_id = $1',t)
      into n using current_setting('atlas.lab.org_a')::uuid;
    if n <> 0 then raise exception 'P0_ANALYTICS_ACTOR_B_CROSS_READ_%',t; end if;
  end loop;
end $$;

-- Anonymous access must fail (no fallback to a permissive stub).
reset role;
set local role anon;
select set_config('request.jwt.claim.sub','',true) as sub,
       set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$
declare t text;
begin
  foreach t in array array['analytics_source_registry','analytics_metric_definitions',
      'analytics_observations','analytics_dashboard_definitions','analytics_alert_rules']
  loop
    begin
      execute format('select count(*) from public.%I',t);
      raise exception 'P0_ANALYTICS_ANON_TABLE_ACCESS_%',t;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;

-- In-transaction revocation checks fresh statements. This does not certify
-- committed revocation racing another connection or an already-in-flight write.
reset role;
update public.organization_members set status = 'suspended'
where org_id = :'org_a'::uuid and user_id = :'actor_a'::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'actor_a', true) as sub,
       set_config('request.jwt.claims', json_build_object('sub',:'actor_a','role','authenticated')::text,true) as claims \gset
do $$
declare t text; n bigint;
begin
  if coalesce(public.has_identity_permission(current_setting('atlas.lab.org_a')::uuid,'analytics.manage'),false)
  then raise exception 'P0_ANALYTICS_REVOKED_PERMISSION'; end if;
  foreach t in array array['analytics_source_registry','analytics_metric_definitions',
      'analytics_observations','analytics_dashboard_definitions','analytics_alert_rules']
  loop
    execute format('select count(*) from public.%I where org_id = $1',t)
      into n using current_setting('atlas.lab.org_a')::uuid;
    if n <> 0 then raise exception 'P0_ANALYTICS_REVOKED_READ_%',t; end if;
  end loop;
  begin
    insert into public.analytics_alert_rules(org_id,metric_id,name,comparator,threshold,created_by,updated_by)
      values (current_setting('atlas.lab.org_a')::uuid,current_setting('atlas.lab.metric_a')::uuid,
        'Revoked','gt',1,auth.uid(),auth.uid());
    raise exception 'P0_ANALYTICS_REVOKED_MUTATION';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
rollback;
\echo ANALYTICS_TENANT_SQL_REGRESSION_OK
