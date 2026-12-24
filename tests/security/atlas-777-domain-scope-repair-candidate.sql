-- LAB-ONLY remediation candidate. Not a production migration.
-- Run only through the existing ephemeral native Foundation bootstrap.
-- Preserve original source migrations, RPC signatures and grants.
alter table public.people_workers add constraint atlas_777_worker_org_id_unique unique (org_id,id);
alter table public.people_time_entries add constraint atlas_777_time_worker_scope_fk
  foreign key (org_id,worker_id) references public.people_workers(org_id,id);
alter table public.people_compensation add constraint atlas_777_comp_worker_scope_fk
  foreign key (org_id,worker_id) references public.people_workers(org_id,id);
alter table public.people_deductions add constraint atlas_777_deduction_worker_scope_fk
  foreign key (org_id,worker_id) references public.people_workers(org_id,id);

create or replace function public.payroll_upsert_line(
  p_org_id uuid,p_run_id uuid,p_worker_id uuid,
  p_regular_hours numeric,p_overtime_hours numeric,p_hourly_rate numeric,p_overtime_multiplier numeric,
  p_salary_period_amount numeric,p_pretax_deductions numeric,p_taxes_withheld numeric,p_posttax_deductions numeric
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid; v_gross numeric(16,2); v_net numeric(16,2); v_status text;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
  select status into v_status from public.payroll_runs where id=p_run_id and org_id=p_org_id for update;
  if not found then raise exception 'payroll_run_not_found'; end if;
  -- Revalidate after the potentially blocking business-row lock. Hold the
  -- membership lock until commit so membership suspension/deletion cannot
  -- race the subsequent mutation. Role-policy revocation needs its own tests.
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if v_status not in ('draft','calculated') then raise exception 'payroll_run_not_editable'; end if;
  if not exists(select 1 from public.people_workers where id=p_worker_id and org_id=p_org_id and status='active') then raise exception 'active_worker_not_found'; end if;
  if (p_hourly_rate is null) = (p_salary_period_amount is null) then raise exception 'choose_hourly_or_salary'; end if;
  if coalesce(p_regular_hours,0)<0 or coalesce(p_overtime_hours,0)<0 or coalesce(p_pretax_deductions,0)<0 or coalesce(p_taxes_withheld,0)<0 or coalesce(p_posttax_deductions,0)<0 then raise exception 'negative_payroll_input'; end if;

  v_gross:=round(case when p_hourly_rate is not null
    then coalesce(p_regular_hours,0)*p_hourly_rate + coalesce(p_overtime_hours,0)*p_hourly_rate*coalesce(p_overtime_multiplier,1.5)
    else p_salary_period_amount end,2);
  v_net:=round(v_gross-coalesce(p_pretax_deductions,0)-coalesce(p_taxes_withheld,0)-coalesce(p_posttax_deductions,0),2);
  if v_net < 0 then raise exception 'deductions_exceed_gross'; end if;

  insert into public.payroll_run_lines(
    org_id,run_id,worker_id,regular_hours,overtime_hours,hourly_rate,overtime_multiplier,salary_period_amount,
    gross_pay,pretax_deductions,taxes_withheld,posttax_deductions,net_pay,calculation,created_by
  ) values(
    p_org_id,p_run_id,p_worker_id,coalesce(p_regular_hours,0),coalesce(p_overtime_hours,0),p_hourly_rate,coalesce(p_overtime_multiplier,1.5),p_salary_period_amount,
    v_gross,coalesce(p_pretax_deductions,0),coalesce(p_taxes_withheld,0),coalesce(p_posttax_deductions,0),v_net,
    jsonb_build_object('version','payroll-core-v1','tax_source','governed_input','direct_deposit_executed',false,'tax_filing_executed',false),auth.uid()
  )
  on conflict(org_id,run_id,worker_id) do update set
    regular_hours=excluded.regular_hours,overtime_hours=excluded.overtime_hours,hourly_rate=excluded.hourly_rate,
    overtime_multiplier=excluded.overtime_multiplier,salary_period_amount=excluded.salary_period_amount,gross_pay=excluded.gross_pay,
    pretax_deductions=excluded.pretax_deductions,taxes_withheld=excluded.taxes_withheld,posttax_deductions=excluded.posttax_deductions,
    net_pay=excluded.net_pay,calculation=excluded.calculation
  returning id into v_id;
  update public.payroll_runs set status='draft',approved_by=null,approved_at=null where id=p_run_id and org_id=p_org_id;
  return v_id;
end $$;


-- CREATE OR REPLACE preserves the existing ACL; reassert no anonymous access.
revoke all on function public.payroll_upsert_line(uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) from public,anon;
grant execute on function public.payroll_upsert_line(uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) to authenticated;

-- D019 reconstructed lab-only ACL closure; original recovered bytes unavailable.
-- Match the existing federal-tax least-privilege pattern, preserve owner/service ACL.
REVOKE ALL PRIVILEGES ON TABLE public.care_caregivers, public.care_people, public.care_plans, public.care_time_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.care_caregivers, public.care_people, public.care_plans, public.care_time_entries TO authenticated;

-- D019: isolated repair candidate for observed worker creation race.
create or replace function public.people_create_worker(
  p_org_id uuid,p_full_name text,p_email text default null,p_department text default null,
  p_job_title text default null,p_worker_type text default 'employee'
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
  if nullif(btrim(coalesce(p_full_name,'')),'') is null then raise exception 'full_name_required'; end if;
  if p_worker_type not in ('employee','contractor') then raise exception 'invalid_worker_type'; end if;
  -- Revalidate after potentially blocking relation lock; hold active membership
  -- until commit. Independent role-policy revocation is still not certified.
  lock table public.people_workers in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'hr.write') then
    raise exception 'hr_write_required';
  end if;
  insert into public.people_workers(org_id,full_name,email,department,job_title,worker_type,created_by)
  values(p_org_id,btrim(p_full_name),nullif(btrim(coalesce(p_email,'')),''),nullif(btrim(coalesce(p_department,'')),''),
    nullif(btrim(coalesce(p_job_title,'')),''),p_worker_type,auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- D019: repair observed unauthorized update in run 50278877257.
create or replace function public.people_update_worker(
  p_org_id uuid,p_worker_id uuid,p_full_name text,p_email text,p_department text,p_job_title text,p_status text
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
  if p_status not in ('active','leave','terminated') then raise exception 'invalid_worker_status'; end if;
  -- Revalidate authorization after the business row lock. Preserve tenant scope.
  perform 1 from public.people_workers
    where id=p_worker_id and org_id=p_org_id for update;
  if not found then raise exception 'worker_not_found'; end if;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'hr.write') then
    raise exception 'hr_write_required';
  end if;
  update public.people_workers set full_name=btrim(p_full_name),email=nullif(btrim(coalesce(p_email,'')),''),
    department=nullif(btrim(coalesce(p_department,'')),''),job_title=nullif(btrim(coalesce(p_job_title,'')),''),
    status=p_status
  where id=p_worker_id and org_id=p_org_id;
  if not found then raise exception 'worker_not_found'; end if;
  return p_worker_id;
end $$;

-- D019: extend the lab-only membership revocation repair to every remaining
-- RPC. Acquire the existing business relation/row lock before the membership
-- lock; recheck the canonical permission after any blocking lock. Preserve
-- historical migration bodies apart from these additions, and retain all
-- signature, ACL, business rule and fail-closed checks. This is not a policy
-- override/concurrent role-permission certification or a production migration.

create or replace function public.people_create_requisition(p_org_id uuid,p_title text,p_department text default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
  lock table public.people_requisitions in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'hr.write') then
    raise exception 'hr_write_required';
  end if;
  insert into public.people_requisitions(org_id,title,department,status,created_by)
  values(p_org_id,btrim(p_title),nullif(btrim(coalesce(p_department,'')),''),'open',auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.people_create_candidate(p_org_id uuid,p_full_name text,p_email text default null,p_phone text default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
  lock table public.people_candidates in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'hr.write') then
    raise exception 'hr_write_required';
  end if;
  insert into public.people_candidates(org_id,full_name,email,phone,created_by)
  values(p_org_id,btrim(p_full_name),nullif(btrim(coalesce(p_email,'')),''),nullif(btrim(coalesce(p_phone,'')),''),auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.people_create_application(p_org_id uuid,p_requisition_id uuid,p_candidate_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
  lock table public.people_applications in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'hr.write') then
    raise exception 'hr_write_required';
  end if;
  insert into public.people_applications(org_id,requisition_id,candidate_id,created_by)
  select p_org_id,r.id,c.id,auth.uid() from public.people_requisitions r, public.people_candidates c
  where r.id=p_requisition_id and r.org_id=p_org_id and c.id=p_candidate_id and c.org_id=p_org_id
  returning id into v_id;
  if v_id is null then raise exception 'requisition_or_candidate_not_found'; end if;
  return v_id;
end $$;

create or replace function public.people_set_compensation(
  p_org_id uuid,p_worker_id uuid,p_pay_type text,p_hourly_rate numeric,p_annual_salary numeric,p_effective_from date
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
  lock table public.people_compensation in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if (p_pay_type='hourly' and (p_hourly_rate is null or p_annual_salary is not null))
     or (p_pay_type='salary' and (p_annual_salary is null or p_hourly_rate is not null))
     or p_pay_type not in ('hourly','salary') then raise exception 'invalid_compensation'; end if;
  update public.people_compensation set effective_to=p_effective_from-1
    where org_id=p_org_id and worker_id=p_worker_id and effective_to is null and effective_from < p_effective_from;
  insert into public.people_compensation(org_id,worker_id,pay_type,hourly_rate,annual_salary,effective_from,created_by)
  values(p_org_id,p_worker_id,p_pay_type,p_hourly_rate,p_annual_salary,p_effective_from,auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.people_set_deduction(
  p_org_id uuid,p_worker_id uuid,p_code text,p_label text,p_treatment text,p_calculation_type text,p_amount numeric,p_active boolean default true
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid; v_code text:=upper(btrim(p_code));
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
  lock table public.people_deductions in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if p_treatment not in ('pretax','posttax') or p_calculation_type not in ('fixed','percent') or p_amount < 0
     or (p_calculation_type='percent' and p_amount > 1) then raise exception 'invalid_deduction'; end if;
  insert into public.people_deductions(org_id,worker_id,code,label,treatment,calculation_type,amount,active,created_by)
  values(p_org_id,p_worker_id,v_code,btrim(p_label),p_treatment,p_calculation_type,p_amount,coalesce(p_active,true),auth.uid())
  on conflict(org_id,worker_id,code) do update set label=excluded.label,treatment=excluded.treatment,
    calculation_type=excluded.calculation_type,amount=excluded.amount,active=excluded.active
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.payroll_create_schedule(p_org_id uuid,p_name text,p_frequency text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
  lock table public.payroll_schedules in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if p_frequency not in ('weekly','biweekly','semimonthly','monthly') then raise exception 'invalid_pay_frequency'; end if;
  insert into public.payroll_schedules(org_id,name,frequency,created_by)
  values(p_org_id,btrim(p_name),p_frequency,auth.uid())
  on conflict(org_id,name) do update set frequency=excluded.frequency,active=true
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.payroll_create_run(
  p_org_id uuid,p_schedule_id uuid,p_period_start date,p_period_end date,p_pay_date date
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
  lock table public.payroll_runs in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if p_period_end < p_period_start or p_pay_date < p_period_end then raise exception 'invalid_pay_period'; end if;
  if p_schedule_id is not null and not exists(select 1 from public.payroll_schedules where id=p_schedule_id and org_id=p_org_id and active) then raise exception 'pay_schedule_not_found'; end if;
  insert into public.payroll_runs(org_id,schedule_id,period_start,period_end,pay_date,created_by)
  values(p_org_id,p_schedule_id,p_period_start,p_period_end,p_pay_date,auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.payroll_record_federal_w4_election(
  p_org_id uuid,
  p_worker_id uuid,
  p_form_year integer,
  p_filing_status text,
  p_step2_checkbox boolean default false,
  p_step3_credits numeric default 0,
  p_step4a_other_income numeric default 0,
  p_step4b_deductions numeric default 0,
  p_step4c_extra_withholding numeric default 0,
  p_exempt boolean default false,
  p_nonresident_alien boolean default false,
  p_effective_from date default current_date,
  p_source_evidence_hash text default null
) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
  lock table public.payroll_federal_w4_elections in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if not exists(select 1 from public.people_workers w where w.id=p_worker_id and w.org_id=p_org_id) then
    raise exception 'worker_not_found';
  end if;
  if p_filing_status not in ('married_filing_jointly','single_or_married_filing_separately','head_of_household') then
    raise exception 'unsupported_filing_status';
  end if;
  if p_form_year < 2019 then raise exception 'unsupported_w4_year'; end if;
  if p_source_evidence_hash is null or nullif(btrim(p_source_evidence_hash),'') is null then
    raise exception 'w4_source_evidence_required';
  end if;
  if coalesce(p_step3_credits,0)<0 or coalesce(p_step4a_other_income,0)<0 or coalesce(p_step4b_deductions,0)<0 or coalesce(p_step4c_extra_withholding,0)<0 then
    raise exception 'negative_w4_input';
  end if;
  insert into public.payroll_federal_w4_elections(
    org_id,worker_id,form_year,filing_status,step2_checkbox,step3_credits,step4a_other_income,
    step4b_deductions,step4c_extra_withholding,exempt,nonresident_alien,effective_from,
    source_evidence_hash,created_by
  ) values(
    p_org_id,p_worker_id,p_form_year,p_filing_status,coalesce(p_step2_checkbox,false),coalesce(p_step3_credits,0),
    coalesce(p_step4a_other_income,0),coalesce(p_step4b_deductions,0),coalesce(p_step4c_extra_withholding,0),
    coalesce(p_exempt,false),coalesce(p_nonresident_alien,false),p_effective_from,btrim(p_source_evidence_hash),auth.uid()
  ) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.care_create_participant(p_org_id uuid,p_display_name text,p_eligibility_status text default 'pending')
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'care.write') then raise exception 'care_write_required'; end if;
  lock table public.care_people in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'care.write') then
    raise exception 'care_write_required';
  end if;
  if p_eligibility_status not in ('pending','eligible','ineligible','review') then raise exception 'invalid_eligibility_status'; end if;
  insert into public.care_people(org_id,display_name,eligibility_status,eligibility_verified_at,created_by)
  values(p_org_id,btrim(p_display_name),p_eligibility_status,case when p_eligibility_status='eligible' then now() else null end,auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.care_create_caregiver(
  p_org_id uuid,p_full_name text,p_worker_id uuid default null,p_authorization_status text default 'pending',
  p_certification_status text default 'pending',p_certification_expires_on date default null
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'care.write') then raise exception 'care_write_required'; end if;
  lock table public.care_caregivers in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'care.write') then
    raise exception 'care_write_required';
  end if;
  if p_authorization_status not in ('pending','authorized','suspended') then raise exception 'invalid_caregiver_authorization'; end if;
  if p_certification_status not in ('pending','verified','expired') then raise exception 'invalid_certification_status'; end if;
  if p_worker_id is not null and not exists(select 1 from public.people_workers where id=p_worker_id and org_id=p_org_id) then
    raise exception 'caregiver_worker_not_found';
  end if;
  insert into public.care_caregivers(org_id,worker_id,full_name,authorization_status,certification_status,certification_expires_on,created_by)
  values(p_org_id,p_worker_id,btrim(p_full_name),p_authorization_status,p_certification_status,p_certification_expires_on,auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.care_create_plan(
  p_org_id uuid,p_participant_id uuid,p_caregiver_id uuid,p_name text,p_start_date date,p_end_date date,p_authorized_minutes_per_week integer
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid; v_eligibility text; v_auth text; v_cert text; v_expiry date;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'care.write') then raise exception 'care_write_required'; end if;
  lock table public.care_plans in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'care.write') then
    raise exception 'care_write_required';
  end if;
  if p_authorized_minutes_per_week < 1 or p_authorized_minutes_per_week > 10080 then raise exception 'invalid_weekly_minutes'; end if;
  if p_end_date is not null and p_end_date < p_start_date then raise exception 'invalid_plan_dates'; end if;

  select eligibility_status into v_eligibility from public.care_people where id=p_participant_id and org_id=p_org_id;
  if not found then raise exception 'care_participant_not_found'; end if;
  select authorization_status,certification_status,certification_expires_on into v_auth,v_cert,v_expiry
    from public.care_caregivers where id=p_caregiver_id and org_id=p_org_id and active;
  if not found then raise exception 'caregiver_not_found'; end if;
  if v_eligibility <> 'eligible' then raise exception 'participant_not_eligible'; end if;
  if v_auth <> 'authorized' then raise exception 'caregiver_not_authorized'; end if;
  if v_cert <> 'verified' or (v_expiry is not null and v_expiry < p_start_date) then raise exception 'caregiver_certification_not_verified'; end if;

  insert into public.care_plans(org_id,participant_id,caregiver_id,name,start_date,end_date,authorized_minutes_per_week,status,created_by)
  values(p_org_id,p_participant_id,p_caregiver_id,btrim(p_name),p_start_date,p_end_date,p_authorized_minutes_per_week,'active',auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.care_create_time_entry(
  p_org_id uuid,p_plan_id uuid,p_work_date date,p_started_at timestamptz,p_ended_at timestamptz
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_id uuid; v_participant uuid; v_caregiver uuid; v_plan_status text; v_start date; v_end date; v_limit integer;
  v_eligibility text; v_auth text; v_cert text; v_cert_expiry date; v_minutes integer; v_used integer;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'care.write') then raise exception 'care_write_required'; end if;
  lock table public.care_time_entries in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'care.write') then
    raise exception 'care_write_required';
  end if;
  if p_ended_at <= p_started_at then raise exception 'invalid_time_range'; end if;
  v_minutes:=ceil(extract(epoch from (p_ended_at-p_started_at))/60.0)::integer;
  if v_minutes < 1 or v_minutes > 1440 then raise exception 'invalid_minutes'; end if;

  select participant_id,caregiver_id,status,start_date,end_date,authorized_minutes_per_week
    into v_participant,v_caregiver,v_plan_status,v_start,v_end,v_limit
    from public.care_plans where id=p_plan_id and org_id=p_org_id;
  if not found then raise exception 'care_plan_not_found'; end if;
  if v_plan_status <> 'active' then raise exception 'care_plan_not_active'; end if;
  if p_work_date < v_start or (v_end is not null and p_work_date > v_end) then raise exception 'outside_care_plan_dates'; end if;

  select eligibility_status into v_eligibility from public.care_people where id=v_participant and org_id=p_org_id;
  select authorization_status,certification_status,certification_expires_on into v_auth,v_cert,v_cert_expiry
    from public.care_caregivers where id=v_caregiver and org_id=p_org_id and active;
  if v_eligibility <> 'eligible' then raise exception 'participant_not_eligible'; end if;
  if v_auth <> 'authorized' then raise exception 'caregiver_not_authorized'; end if;
  if v_cert <> 'verified' or (v_cert_expiry is not null and v_cert_expiry < p_work_date) then raise exception 'caregiver_certification_not_verified'; end if;

  if exists(
    select 1 from public.care_time_entries e
    where e.org_id=p_org_id and e.caregiver_id=v_caregiver and e.status <> 'rejected'
      and tstzrange(e.started_at,e.ended_at,'[)') && tstzrange(p_started_at,p_ended_at,'[)')
  ) then raise exception 'overlapping_time_entry'; end if;

  select coalesce(sum(minutes),0)::integer into v_used from public.care_time_entries e
    where e.org_id=p_org_id and e.plan_id=p_plan_id and e.status <> 'rejected'
      and e.work_date >= date_trunc('week',p_work_date::timestamp)::date
      and e.work_date < (date_trunc('week',p_work_date::timestamp)+interval '7 days')::date;
  if v_used + v_minutes > v_limit then raise exception 'authorized_minutes_exceeded'; end if;

  insert into public.care_time_entries(org_id,plan_id,participant_id,caregiver_id,work_date,started_at,ended_at,minutes,created_by)
  values(p_org_id,p_plan_id,v_participant,v_caregiver,p_work_date,p_started_at,p_ended_at,v_minutes,auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.people_create_time_entry(
  p_org_id uuid,p_worker_id uuid,p_work_date date,p_clock_in timestamptz,p_clock_out timestamptz,p_break_minutes integer default 0
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid; v_own boolean;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  select exists(select 1 from public.people_workers where id=p_worker_id and org_id=p_org_id and user_id=auth.uid()) into v_own;
  if not public.has_identity_permission(p_org_id,'hr.write')
     and not (v_own and public.has_identity_permission(p_org_id,'payroll.self')) then
    raise exception 'people_time_write_required';
  end if;
  lock table public.people_time_entries in row exclusive mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found then raise exception 'people_time_write_required'; end if;
  select exists(select 1 from public.people_workers where id=p_worker_id and org_id=p_org_id and user_id=auth.uid()) into v_own;
  if not public.has_identity_permission(p_org_id,'hr.write')
     and not (v_own and public.has_identity_permission(p_org_id,'payroll.self')) then
    raise exception 'people_time_write_required';
  end if;
  if p_work_date is null or p_break_minutes < 0 or (p_clock_out is not null and (p_clock_in is null or p_clock_out <= p_clock_in)) then
    raise exception 'invalid_time_entry';
  end if;
  insert into public.people_time_entries(org_id,worker_id,work_date,clock_in,clock_out,break_minutes,created_by)
  values(p_org_id,p_worker_id,p_work_date,p_clock_in,p_clock_out,coalesce(p_break_minutes,0),auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.people_transition_time_entry(p_org_id uuid,p_entry_id uuid,p_action text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_status text; v_worker uuid; v_own boolean; v_next text;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  select status,worker_id into v_status,v_worker from public.people_time_entries where id=p_entry_id and org_id=p_org_id for update;
  if not found then raise exception 'time_entry_not_found'; end if;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found then
    if p_action in ('approve','reject') then raise exception 'hr_write_required'; end if;
    raise exception 'people_time_write_required';
  end if;
  select exists(select 1 from public.people_workers where id=v_worker and org_id=p_org_id and user_id=auth.uid()) into v_own;
  if p_action='submit' then
    if v_status <> 'draft' then raise exception 'time_entry_submit_invalid_state'; end if;
    if not public.has_identity_permission(p_org_id,'hr.write')
       and not (v_own and public.has_identity_permission(p_org_id,'payroll.self')) then raise exception 'people_time_write_required'; end if;
    v_next:='submitted';
  elsif p_action in ('approve','reject') then
    if v_status <> 'submitted' then raise exception 'time_entry_review_invalid_state'; end if;
    if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
    v_next:=case when p_action='approve' then 'approved' else 'rejected' end;
  else raise exception 'invalid_time_action';
  end if;
  update public.people_time_entries set status=v_next,
    approved_by=case when v_next='approved' then auth.uid() else null end,
    approved_at=case when v_next='approved' then now() else null end
  where id=p_entry_id and org_id=p_org_id;
  return p_entry_id;
end $$;

create or replace function public.people_transition_application(p_org_id uuid,p_application_id uuid,p_next_stage text,p_reason text default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_current text; v_allowed boolean;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if not public.has_identity_permission(p_org_id,'hr.write') then raise exception 'hr_write_required'; end if;
  select stage into v_current from public.people_applications where id=p_application_id and org_id=p_org_id for update;
  if not found then raise exception 'application_not_found'; end if;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'hr.write') then
    raise exception 'hr_write_required';
  end if;
  if v_current in ('hired','rejected','withdrawn') then raise exception 'terminal_application_state'; end if;
  v_allowed:=case v_current
    when 'applied' then p_next_stage in ('screening','rejected','withdrawn')
    when 'screening' then p_next_stage in ('assessment','interview','rejected','withdrawn')
    when 'assessment' then p_next_stage in ('interview','rejected','withdrawn')
    when 'interview' then p_next_stage in ('offer','rejected','withdrawn')
    when 'offer' then p_next_stage in ('hired','rejected','withdrawn')
    else false end;
  if not v_allowed then raise exception 'invalid_application_transition'; end if;
  if p_next_stage in ('rejected','withdrawn') and nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'decision_reason_required'; end if;
  update public.people_applications set stage=p_next_stage,
    decision_reason=case when p_next_stage in ('rejected','withdrawn') then btrim(p_reason) else null end
  where id=p_application_id and org_id=p_org_id;
  return p_application_id;
end $$;

create or replace function public.payroll_transition_run(p_org_id uuid,p_run_id uuid,p_action text,p_reason text default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_status text; v_next text;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  select status into v_status from public.payroll_runs where id=p_run_id and org_id=p_org_id for update;
  if not found then raise exception 'payroll_run_not_found'; end if;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found then
    if p_action='calculate' then raise exception 'payroll_write_required'; end if;
    raise exception 'payroll_approve_required';
  end if;

  if p_action='calculate' then
    if not public.has_identity_permission(p_org_id,'payroll.write') then raise exception 'payroll_write_required'; end if;
    if v_status not in ('draft','calculated') then raise exception 'payroll_calculate_invalid_state'; end if;
    if not exists(select 1 from public.payroll_run_lines where org_id=p_org_id and run_id=p_run_id) then raise exception 'payroll_lines_required'; end if;
    v_next:='calculated';
  elsif p_action='approve' then
    if not public.has_identity_permission(p_org_id,'payroll.approve') then raise exception 'payroll_approve_required'; end if;
    if v_status <> 'calculated' then raise exception 'payroll_approve_invalid_state'; end if;
    v_next:='approved';
  elsif p_action='lock' then
    if not public.has_identity_permission(p_org_id,'payroll.approve') then raise exception 'payroll_approve_required'; end if;
    if v_status <> 'approved' then raise exception 'payroll_lock_invalid_state'; end if;
    v_next:='locked';
  elsif p_action='void' then
    if not public.has_identity_permission(p_org_id,'payroll.approve') then raise exception 'payroll_approve_required'; end if;
    if v_status='locked' then raise exception 'locked_payroll_run_immutable'; end if;
    if nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'void_reason_required'; end if;
    v_next:='void';
  else raise exception 'invalid_payroll_action';
  end if;

  update public.payroll_runs set status=v_next,
    approved_by=case when v_next in ('approved','locked') then auth.uid() else approved_by end,
    approved_at=case when v_next in ('approved','locked') then coalesce(approved_at,now()) else approved_at end,
    void_reason=case when v_next='void' then btrim(p_reason) else void_reason end
  where id=p_run_id and org_id=p_org_id;
  return p_run_id;
end $$;

create or replace function public.payroll_determine_us_federal_2026(
  p_org_id uuid,
  p_run_id uuid,
  p_worker_id uuid,
  p_ytd_social_security_wages numeric default 0,
  p_ytd_medicare_wages numeric default 0,
  p_ytd_futa_wages numeric default 0,
  p_ytd_evidence_hash text default null
) returns uuid
language plpgsql
security definer
set search_path=public,extensions,pg_temp
as $$
declare
  v_run record;
  v_line public.payroll_run_lines%rowtype;
  v_w4 public.payroll_federal_w4_elections%rowtype;
  v_output jsonb;
  v_input jsonb;
  v_input_hash text;
  v_rule_pack_id uuid;
  v_rule_checksum text;
  v_existing_id uuid;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;
  if not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if least(
    coalesce(p_ytd_social_security_wages,0),
    coalesce(p_ytd_medicare_wages,0),
    coalesce(p_ytd_futa_wages,0)
  ) < 0 then
    raise exception 'negative_ytd_tax_input';
  end if;
  if greatest(
    coalesce(p_ytd_social_security_wages,0),
    coalesce(p_ytd_medicare_wages,0),
    coalesce(p_ytd_futa_wages,0)
  ) > 0 and nullif(btrim(coalesce(p_ytd_evidence_hash,'')),'') is null then
    raise exception 'ytd_evidence_required';
  end if;

  select r.id,r.org_id,r.pay_date,r.status,s.frequency
  into v_run
  from public.payroll_runs r
  left join public.payroll_schedules s
    on s.id=r.schedule_id and s.org_id=r.org_id
  where r.id=p_run_id and r.org_id=p_org_id
  for update of r;

  if not found then
    raise exception 'payroll_run_not_found';
  end if;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found or not public.has_identity_permission(p_org_id,'payroll.write') then
    raise exception 'payroll_write_required';
  end if;
  if v_run.status not in ('draft','calculated') then
    raise exception 'payroll_run_not_editable';
  end if;
  if v_run.frequency is null then
    raise exception 'payroll_schedule_required_for_tax';
  end if;

  select l.*
  into v_line
  from public.payroll_run_lines l
  where l.org_id=p_org_id and l.run_id=p_run_id and l.worker_id=p_worker_id;

  if not found then
    raise exception 'payroll_line_not_found';
  end if;
  -- Wave 2 cannot infer FIT/FICA/FUTA taxability from an unclassified pretax deduction.
  if coalesce(v_line.pretax_deductions,0) <> 0 then
    raise exception 'unsupported_pretax_taxability';
  end if;

  select w.*
  into v_w4
  from public.payroll_federal_w4_elections w
  where w.org_id=p_org_id
    and w.worker_id=p_worker_id
    and w.effective_from<=v_run.pay_date
  order by w.effective_from desc,w.created_at desc
  limit 1;

  if not found then
    raise exception 'w4_election_not_found';
  end if;

  select public.payroll_calculate_us_federal_2026(
    p_org_id,
    v_run.pay_date,
    v_run.frequency,
    v_line.gross_pay,
    v_line.gross_pay,
    v_line.gross_pay,
    coalesce(p_ytd_social_security_wages,0),
    coalesce(p_ytd_medicare_wages,0),
    coalesce(p_ytd_futa_wages,0),
    v_w4.form_year,
    v_w4.filing_status,
    v_w4.step2_checkbox,
    v_w4.step3_credits,
    v_w4.step4a_other_income,
    v_w4.step4b_deductions,
    v_w4.step4c_extra_withholding,
    v_w4.exempt,
    v_w4.nonresident_alien,
    'regular',
    false
  ) into v_output;

  v_rule_pack_id:=(v_output->>'rule_pack_id')::uuid;
  v_rule_checksum:=v_output->>'rule_checksum';

  v_input:=jsonb_build_object(
    'run_id',p_run_id,
    'worker_id',p_worker_id,
    'pay_date',v_run.pay_date,
    'frequency',v_run.frequency,
    'gross_pay',v_line.gross_pay,
    'taxable_wages',v_line.gross_pay,
    'fica_wages',v_line.gross_pay,
    'futa_wages',v_line.gross_pay,
    'ytd_social_security_wages',coalesce(p_ytd_social_security_wages,0),
    'ytd_medicare_wages',coalesce(p_ytd_medicare_wages,0),
    'ytd_futa_wages',coalesce(p_ytd_futa_wages,0),
    'ytd_evidence_hash',nullif(btrim(coalesce(p_ytd_evidence_hash,'')),''),
    'w4_election_id',v_w4.id,
    'w4_source_evidence_hash',v_w4.source_evidence_hash,
    'w4_form_year',v_w4.form_year,
    'filing_status',v_w4.filing_status,
    'step2_checkbox',v_w4.step2_checkbox,
    'step3_credits',v_w4.step3_credits,
    'step4a_other_income',v_w4.step4a_other_income,
    'step4b_deductions',v_w4.step4b_deductions,
    'step4c_extra_withholding',v_w4.step4c_extra_withholding,
    'exempt',v_w4.exempt,
    'nonresident_alien',v_w4.nonresident_alien,
    'wage_method','regular',
    'special_tax_treatment',false
  );

  v_input_hash:=encode(
    extensions.digest(convert_to(v_input::text,'UTF8'),'sha256'),
    'hex'
  );

  select d.id into v_existing_id
  from public.payroll_tax_determinations d
  where d.org_id=p_org_id
    and d.run_id=p_run_id
    and d.worker_id=p_worker_id
    and d.input_hash=v_input_hash
  limit 1;

  if v_existing_id is not null then
    return v_existing_id;
  end if;

  insert into public.payroll_tax_determinations(
    org_id,run_id,worker_id,rule_pack_id,w4_election_id,pay_date,
    calculation_version,input_snapshot,output_snapshot,input_hash,rule_checksum,created_by
  ) values(
    p_org_id,p_run_id,p_worker_id,v_rule_pack_id,v_w4.id,v_run.pay_date,
    coalesce(v_output->>'rule_version','us-federal-2026-v1'),
    v_input,v_output,v_input_hash,v_rule_checksum,auth.uid()
  ) returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.care_transition_time_entry(p_org_id uuid,p_entry_id uuid,p_action text,p_reason text default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_status text; v_next text;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  select status into v_status from public.care_time_entries where id=p_entry_id and org_id=p_org_id for update;
  if not found then raise exception 'care_time_entry_not_found'; end if;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found then
    if p_action='submit' then raise exception 'care_write_required'; end if;
    raise exception 'care_approve_required';
  end if;

  if p_action='submit' then
    if not public.has_identity_permission(p_org_id,'care.write') then raise exception 'care_write_required'; end if;
    if v_status <> 'draft' then raise exception 'care_submit_invalid_state'; end if;
    v_next:='submitted';
  elsif p_action='approve' then
    if not public.has_identity_permission(p_org_id,'care.approve') then raise exception 'care_approve_required'; end if;
    if v_status <> 'submitted' then raise exception 'care_approve_invalid_state'; end if;
    v_next:='approved';
  elsif p_action='reject' then
    if not public.has_identity_permission(p_org_id,'care.approve') then raise exception 'care_approve_required'; end if;
    if v_status <> 'submitted' then raise exception 'care_reject_invalid_state'; end if;
    if nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'care_rejection_reason_required'; end if;
    v_next:='rejected';
  else raise exception 'invalid_care_time_action';
  end if;

  update public.care_time_entries
  set status=v_next,
      payroll_ready=(v_next='approved'),
      approved_by=case when v_next='approved' then auth.uid() else null end,
      approved_at=case when v_next='approved' then now() else null end,
      rejection_reason=case when v_next='rejected' then btrim(p_reason) else null end
  where id=p_entry_id and org_id=p_org_id;
  return p_entry_id;
end $$;

create or replace function public.care_get_capability_readiness(p_org_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  lock table public.identity_role_permissions in access share mode;
  -- D020: hold policy authority stable through the transaction, including absent overrides.
  lock table public.identity_role_permissions, public.organization_role_permissions in share mode;
  perform 1 from public.organization_members
    where org_id=p_org_id and user_id=auth.uid() and status='active'
    for share;
  if not found then raise exception 'care_read_required'; end if;
  if not (
    public.has_identity_permission(p_org_id,'care.read')
    or public.has_identity_permission(p_org_id,'care.write')
    or public.has_identity_permission(p_org_id,'care.approve')
  ) then raise exception 'care_read_required'; end if;
  return jsonb_build_object(
    'as_of',now(),
    'capabilities',jsonb_build_object(
      'payer_eligibility',jsonb_build_object('status','blocked','reason','No verified payer or Medicaid eligibility adapter is configured.'),
      'ehr_exchange',jsonb_build_object('status','blocked','reason','No verified EHR/FHIR/HL7 connection is configured.'),
      'payroll_handoff',jsonb_build_object('status','ready','reason','Approved care time entries are marked payroll_ready for governed downstream handoff.')
    )
  );
end $$;
