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
