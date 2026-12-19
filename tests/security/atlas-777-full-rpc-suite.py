"""22-RPC runtime regression suite; isolated native Auth only.
No production access, no synthetic auth.uid, no certification marker on failure.
"""
import hashlib
import json
import secrets
import uuid
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

SIGNATURES = {
    'people_create_worker': 'uuid,text,text,text,text,text',
    'people_update_worker': 'uuid,uuid,text,text,text,text,text',
    'people_create_time_entry': 'uuid,uuid,date,timestamptz,timestamptz,integer',
    'people_transition_time_entry': 'uuid,uuid,text',
    'people_create_requisition': 'uuid,text,text',
    'people_create_candidate': 'uuid,text,text,text',
    'people_create_application': 'uuid,uuid,uuid',
    'people_transition_application': 'uuid,uuid,text,text',
    'people_set_compensation': 'uuid,uuid,text,numeric,numeric,date',
    'people_set_deduction': 'uuid,uuid,text,text,text,text,numeric,boolean',
    'payroll_create_schedule': 'uuid,text,text',
    'payroll_create_run': 'uuid,uuid,date,date,date',
    'payroll_upsert_line': 'uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric',
    'payroll_transition_run': 'uuid,uuid,text,text',
    'payroll_record_federal_w4_election': 'uuid,uuid,integer,text,boolean,numeric,numeric,numeric,numeric,boolean,boolean,date,text',
    'payroll_determine_us_federal_2026': 'uuid,uuid,uuid,numeric,numeric,numeric,text',
    'care_create_participant': 'uuid,text,text',
    'care_create_caregiver': 'uuid,text,uuid,text,text,date',
    'care_create_plan': 'uuid,uuid,uuid,text,date,date,integer',
    'care_create_time_entry': 'uuid,uuid,date,timestamptz,timestamptz',
    'care_transition_time_entry': 'uuid,uuid,text,text',
    'care_get_capability_readiness': 'uuid',
}

TABLES = (
    'people_workers', 'people_time_entries', 'people_requisitions',
    'people_candidates', 'people_applications', 'people_compensation',
    'people_deductions', 'payroll_schedules', 'payroll_runs',
    'payroll_run_lines', 'payroll_federal_w4_elections',
    'payroll_tax_determinations', 'care_people', 'care_caregivers',
    'care_plans', 'care_time_entries',
)



# Lock business relations in SHARE mode (allows reads, blocks writes).
# Use the original row-lock scenario for payroll_upsert_line; lock the actual
# existing row for transition RPCs and federal determination when applicable.
# The readiness RPC has no business write: block its permission lookup instead.
# This map is independent of the RPC fixture list so missing coverage fails closed.
CONCURRENT_LOCKS = {
    'people_create_worker': ('people_workers', None),
    'people_update_worker': ('people_workers', 'p_worker_id'),
    'people_create_time_entry': ('people_time_entries', None),
    'people_transition_time_entry': ('people_time_entries', 'p_entry_id'),
    'people_create_requisition': ('people_requisitions', None),
    'people_create_candidate': ('people_candidates', None),
    'people_create_application': ('people_applications', None),
    'people_transition_application': ('people_applications', 'p_application_id'),
    'people_set_compensation': ('people_compensation', None),
    'people_set_deduction': ('people_deductions', None),
    'payroll_create_schedule': ('payroll_schedules', None),
    'payroll_create_run': ('payroll_runs', None),
    'payroll_upsert_line': ('payroll_runs', 'p_run_id'),
    'payroll_transition_run': ('payroll_runs', 'p_run_id'),
    'payroll_record_federal_w4_election': ('payroll_federal_w4_elections', None),
    'payroll_determine_us_federal_2026': ('payroll_runs', 'p_run_id'),
    'care_create_participant': ('care_people', None),
    'care_create_caregiver': ('care_caregivers', None),
    'care_create_plan': ('care_plans', None),
    'care_create_time_entry': ('care_time_entries', None),
    'care_transition_time_entry': ('care_time_entries', 'p_entry_id'),
    'care_get_capability_readiness': ('identity_role_permissions', None),
}


# Independent inventory: deny every alternative permission for the same RPC.
POLICY_PERMISSIONS = {
    'payroll_upsert_line': ('payroll.write',),
    'people_create_worker': ('hr.write',),
    'people_update_worker': ('hr.write',),
    'people_create_requisition': ('hr.write',),
    'people_create_candidate': ('hr.write',),
    'people_create_application': ('hr.write',),
    'people_set_compensation': ('payroll.write',),
    'people_set_deduction': ('payroll.write',),
    'payroll_create_schedule': ('payroll.write',),
    'payroll_create_run': ('payroll.write',),
    'payroll_record_federal_w4_election': ('payroll.write',),
    'care_create_participant': ('care.write',),
    'care_create_caregiver': ('care.write',),
    'care_create_plan': ('care.write',),
    'care_create_time_entry': ('care.write',),
    'people_create_time_entry': ('hr.write', 'payroll.self'),
    'people_transition_time_entry': ('hr.write', 'payroll.self'),
    'people_transition_application': ('hr.write',),
    'payroll_transition_run': ('payroll.approve', 'payroll.write'),
    'payroll_determine_us_federal_2026': ('payroll.write',),
    'care_transition_time_entry': ('care.approve', 'care.write'),
    'care_get_capability_readiness': ('care.approve', 'care.read', 'care.write'),
}


def policy_override_sql(rpc, org, actor, role):
    org, actor = str(uuid.UUID(org)), str(uuid.UUID(actor))
    if role != 'owner':
        raise ValueError('unexpected disposable fixture role')
    keys = POLICY_PERMISSIONS[rpc]
    predicate = (f"org_id='{org}' AND role='{role}' AND permission_code IN ("
                 + ','.join(f"'{key}'" for key in keys) + ")")
    values = ','.join(f"('{org}','{role}','{key}',false,'{actor}')" for key in keys)
    return predicate, values


def concurrent_lock_sql(name, args):
    table, row_key = CONCURRENT_LOCKS[name]
    if row_key:
        row = str(uuid.UUID(args[row_key]))
        org = str(uuid.UUID(args['p_org_id']))
        # A missing fixture is not a valid lock. Assert inside the holder
        # transaction before it becomes idle, without creating any DB object.
        return (f"DO $$ BEGIN PERFORM id FROM public.{table} "
                f"WHERE id='{row}' AND org_id='{org}' FOR UPDATE; "
                "IF NOT FOUND THEN RAISE EXCEPTION 'P0_CONCURRENT_LOCK_ROW_MISSING'; "
                "END IF; END $$;")
    mode = 'ACCESS EXCLUSIVE' if name == 'care_get_capability_readiness' else 'SHARE'
    return f'LOCK TABLE public.{table} IN {mode} MODE;'


def concurrent_denial_proven(status, obj, expected, before, after):
    # Never count a timeout, generic failure, a successful read, or a mutation.
    return (status in (400, 401, 403) and isinstance(obj, dict)
            and obj.get('message') in expected and before == after)


def run_remaining_concurrency(query, sql, request, check, snapshot,
                              revocations, token, user, org_a, pg, work, policy=False):
    mode = "POLICY" if policy else "MEMBERSHIP"
    check(set(POLICY_PERMISSIONS) == set(SIGNATURES), "POLICY_INVENTORY")
    check(set(CONCURRENT_LOCKS) == set(SIGNATURES), 'CONCURRENT_LOCK_INVENTORY')
    check(len(revocations) == len(SIGNATURES)
          and {item[0] for item in revocations} == set(SIGNATURES),
          'CONCURRENT_FIXTURE_INVENTORY')
    user = str(uuid.UUID(user))
    org_a = str(uuid.UUID(org_a))
    membership = f"org_id='{org_a}' AND user_id='{user}'"
    # Original payroll row-lock test is already executed above. Do not rerun
    # it here or silently replace its stricter assertion.
    passed = set() if policy else {'payroll_upsert_line'}
    for rpc, args, expected in revocations:
        if rpc in passed:
            continue
        sql('-qc', f"UPDATE public.organization_members SET status='active' WHERE {membership};")
        check(query(f"SELECT status FROM public.organization_members WHERE {membership}") == 'active',
              'CONCURRENT_RESTORE_' + rpc)
        if policy:
            role = query(f"SELECT role FROM public.organization_members WHERE {membership}")
            predicate, values = policy_override_sql(rpc, org_a, user, role)
            check(query(f"SELECT count(*) FROM public.organization_role_permissions WHERE {predicate}") == '0',
                  'POLICY_FIXTURE_ALREADY_OVERRIDDEN_' + rpc)
        before = snapshot()
        app = 'atlas_777_concurrent_' + uuid.uuid4().hex[:12]
        holder = subprocess.Popen(
            ['psql','-X','-Atq','--no-password','-v','ON_ERROR_STOP=1'],
            env=dict(pg, PGAPPNAME=app), cwd=work, text=True,
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        def wait_for(statement):
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                found = query(statement)
                if found:
                    return found
                if holder.poll() is not None:
                    return None
                time.sleep(0.1)
            return None
        with ThreadPoolExecutor(max_workers=1) as executor:
            try:
                holder.stdin.write('BEGIN; ' + concurrent_lock_sql(rpc, args) + '\n')
                holder.stdin.flush()
                pid = wait_for(f"SELECT pid FROM pg_stat_activity WHERE application_name='{app}' AND state='idle in transaction'")
                check(pid is not None and pid.isdigit(), 'CONCURRENT_HOLDER_' + rpc)
                future = executor.submit(request, '/rest/v1/rpc/' + rpc, token, args)
                # Match the actual RPC backend, not an unrelated blocked session.
                blocker = (f"SELECT pid FROM pg_stat_activity WHERE {int(pid)}=ANY(pg_blocking_pids(pid)) "
                           f"AND strpos(query,'{rpc}')>0 AND wait_event_type='Lock' LIMIT 1")
                waiter = wait_for(blocker)
                check(waiter is not None and waiter.isdigit() and not future.done(),
                      'CONCURRENT_WAITER_' + rpc)
                # Separate short-lived session: if authority serialization
                # prevents revocation from committing, do not count a PASS.
                if policy:
                    sql('-qc', "SET lock_timeout='2s'; INSERT INTO public.organization_role_permissions "
                        "(org_id,role,permission_code,allowed,updated_by) VALUES " + values)
                    check(query(f"SELECT count(*) FROM public.organization_role_permissions WHERE {predicate} AND NOT allowed")
                          == str(len(POLICY_PERMISSIONS[rpc])), 'POLICY_REVOCATION_COMMIT_' + rpc)
                    check(query(f"SELECT status FROM public.organization_members WHERE {membership}") == 'active',
                          'POLICY_MEMBERSHIP_MUST_REMAIN_ACTIVE_' + rpc)
                else:
                    sql('-qc', f"SET lock_timeout='2s'; UPDATE public.organization_members SET status='suspended' WHERE {membership};")
                    check(query(f"SELECT status FROM public.organization_members WHERE {membership}") == 'suspended',
                          'CONCURRENT_REVOCATION_COMMIT_' + rpc)
                check(query(blocker) == waiter and not future.done(),
                      'CONCURRENT_RELEASE_ORDER_' + rpc)
                print(f'FULL_RPC_CONCURRENT_{mode}_REVOCATION_COMMITTED_BEFORE_RELEASE ' + rpc, flush=True)
            finally:
                # Always release the blocker, including failed observations.
                if holder.poll() is None:
                    try:
                        holder.stdin.write("ROLLBACK;\n\\q\n")
                        holder.stdin.flush()
                        holder.wait(timeout=3)
                    except (OSError, subprocess.TimeoutExpired):
                        holder.kill()
                        holder.wait()
                holder.stdin.close()
            status, obj = future.result(timeout=16)
        after = snapshot()
        expected_denial = isinstance(obj, dict) and obj.get('message') in expected
        print(f'FULL_RPC_CONCURRENT_RESULT {rpc} http={status} expected_denial={expected_denial} state_unchanged={before == after}', flush=True)
        check(concurrent_denial_proven(status, obj, expected, before, after),
              'CONCURRENT_MUTATION_OR_UNCLASSIFIED_DENIAL_' + rpc)
        if policy:
            check(query(f"SELECT status FROM public.organization_members WHERE {membership}") == 'active',
                  'POLICY_MEMBERSHIP_CHANGED_' + rpc)
            sql('-qc', f"DELETE FROM public.organization_role_permissions WHERE {predicate};")
            check(query(f"SELECT count(*) FROM public.organization_role_permissions WHERE {predicate}") == '0',
                  'POLICY_FIXTURE_RESTORE_' + rpc)
        passed.add(rpc)
        print(f'FULL_RPC_CONCURRENT_{mode}_REVOCATION_OK ' + rpc, flush=True)
    check(passed == set(SIGNATURES), 'CONCURRENT_COVERAGE')
    print(f'FULL_RPC_CONCURRENT_{mode}_REVOCATION_COVERAGE=22/22', flush=True)


def install_late_barriers(sql, query, check):
    """Disposable invoker wrappers pause after the real RPC returns, before commit."""
    for rpc, signature in SIGNATURES.items():
        wrapper = 'atlas_777_late_' + rpc
        args, result = json.loads(query(
            "SELECT json_build_array(pg_get_function_arguments(p.oid),pg_get_function_result(p.oid)) "
            f"FROM pg_proc p WHERE p.oid='public.{rpc}({signature})'::regprocedure"))
        check(result in ('uuid', 'jsonb'), 'LATE_WRAPPER_RETURN_TYPE_' + rpc)
        params = ','.join('$' + str(i+1) for i in range(len(signature.split(','))))
        sql('-qc', f"""CREATE FUNCTION public.{wrapper}({args}) RETURNS {result}
            LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $barrier$
            DECLARE answer {result};
            BEGIN
              answer := public.{rpc}({params});
              PERFORM pg_advisory_xact_lock(777020);
              RETURN answer;
            END $barrier$;
            REVOKE ALL ON FUNCTION public.{wrapper}({signature}) FROM PUBLIC, anon;
            GRANT EXECUTE ON FUNCTION public.{wrapper}({signature}) TO authenticated;""")
    sql('-qc', "NOTIFY pgrst, 'reload schema';")


def late_positive(rpc, args, query, request, check, token, user, org_a, pg, work):
    """Prove actual authority mutation waits while the authorized RPC is uncommitted."""
    app = 'atlas_777_late_' + uuid.uuid4().hex[:12]
    wrapper = 'atlas_777_late_' + rpc
    holder = subprocess.Popen(['psql','-X','-Atq','--no-password','-v','ON_ERROR_STOP=1'],
        env=dict(pg,PGAPPNAME=app),cwd=work,text=True,stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def wait_for(statement):
        deadline = time.monotonic()+5
        while time.monotonic()<deadline:
            value = query(statement)
            if value:
                return value
            if holder.poll() is not None:
                return None
            time.sleep(.1)
        return None
    def invoke():
        for _ in range(10):
            result = request('/rest/v1/rpc/'+wrapper,token,args)
            if result[0] != 404:
                return result
            time.sleep(.2)
        return result
    predicate, values = policy_override_sql(rpc,org_a,user,'owner')
    check(query(f"SELECT count(*) FROM public.organization_role_permissions WHERE {predicate}")=='0',
          'LATE_ORIGINAL_POLICY_' + rpc)
    with ThreadPoolExecutor(max_workers=1) as executor:
        try:
            holder.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(777020);\n")
            holder.stdin.flush()
            pid = wait_for(f"SELECT pid FROM pg_stat_activity WHERE application_name='{app}' AND state='idle in transaction'")
            check(pid is not None and pid.isdigit(),'LATE_HOLDER_' + rpc)
            future = executor.submit(invoke)
            waiter = wait_for(f"SELECT pid FROM pg_stat_activity WHERE {int(pid)}=ANY(pg_blocking_pids(pid)) AND strpos(query,'{wrapper}')>0 AND wait_event_type='Lock'")
            check(waiter is not None and waiter.isdigit() and not future.done(), 'LATE_RPC_AT_POST_RETURN_BARRIER_' + rpc)
            # Both default and override relations must be held through commit.
            check(query(f"""SELECT count(DISTINCT relation) FROM pg_locks
                WHERE pid={int(waiter)} AND granted AND mode='ShareLock'
                AND relation IN ('public.identity_role_permissions'::regclass,'public.organization_role_permissions'::regclass)""")=='2',
                'LATE_AUTHORITY_LOCKS_' + rpc)
            updates = [
                "INSERT INTO public.organization_role_permissions(org_id,role,permission_code,allowed,updated_by) VALUES " + values,
                "DELETE FROM public.identity_role_permissions WHERE role='owner' AND permission_code IN (" +
                ','.join(f"'{k}'" for k in POLICY_PERMISSIONS[rpc]) + ")",
                f"UPDATE public.organization_members SET status='suspended' WHERE org_id='{org_a}' AND user_id='{user}'",
            ]
            for statement in updates:
                attempted = subprocess.run(['psql','-X','-Atq','--no-password','-v','ON_ERROR_STOP=1',
                    '-v','VERBOSITY=verbose','-c',"BEGIN; SET LOCAL lock_timeout='350ms'; "+statement+"; ROLLBACK;"],
                    env=pg,cwd=work,text=True,capture_output=True,timeout=4)
                check(attempted.returncode in (1,3) and '55P03' in attempted.stderr,
                      'LATE_REVOCATION_DID_NOT_WAIT_' + rpc)
                check(not future.done(),'LATE_RPC_RELEASE_ORDER_' + rpc)
        finally:
            if holder.poll() is None:
                try:
                    holder.stdin.write("ROLLBACK;\n\\q\n")
                    holder.stdin.flush()
                    holder.wait(timeout=3)
                except (OSError,subprocess.TimeoutExpired):
                    holder.kill()
                    holder.wait()
            holder.stdin.close()
        status, obj = future.result(timeout=16)
    check(status==200,'LATE_RPC_COMMIT_' + rpc)
    check(query(f"SELECT count(*) FROM public.organization_role_permissions WHERE {predicate}")=='0',
          'LATE_OVERRIDE_STATE_' + rpc)
    print('FULL_RPC_LATE_AUTHORITY_SERIALIZATION_OK ' + rpc,flush=True)
    return status,obj


def run_full_rpc_suite(sql, request, require, token, other_token, user, other_user, org_a, org_b, pg, work):
    """Exercises all exact signatures with genuine Auth tokens and disposable data.
    Committed membership revocation is checked separately from concurrent revocation.
    """
    def query(statement):
        return sql('-Atqc', statement, capture=True).strip()

    def check(condition, marker):
        require(condition, 'P0_FULL_RPC_' + marker)

    check(len(SIGNATURES) == 22, 'INVENTORY')
    signatures = ','.join("('public.%s(%s)')" % item for item in SIGNATURES.items())
    catalog = query("""
        WITH expected(signature) AS (VALUES """ + signatures + """)
        SELECT count(*) FROM expected e
        JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
        WHERE p.prosecdef
          AND has_function_privilege('authenticated',p.oid,'EXECUTE')
          AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
          AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                          WHERE a.grantee=0 AND a.privilege_type='EXECUTE')
        """)
    check(catalog == '22', 'EXACT_SIGNATURE_ACL')
    print('FULL_RPC_EXACT_SIGNATURE_ACL_OK 22', flush=True)

    # The original three-RPC test suspended this fixture owner. Restore only that
    # disposable test membership, not a real account, before the full suite.
    sql('-qc', f"UPDATE public.organization_members SET status='active' WHERE org_id='{org_a}' AND user_id='{user}';")
    code, viewer = request('/auth/v1/signup', body={
        'email': 'atlas-rpc-viewer-' + uuid.uuid4().hex + '@example.com',
        'password': secrets.token_urlsafe(32),
    })
    check(code in (200, 201) and isinstance(viewer, dict), 'VIEWER_SIGNUP')
    viewer_id = str(uuid.UUID(viewer['user']['id']))
    viewer_token = viewer.get('access_token')
    check(isinstance(viewer_token, str) and viewer_token.count('.') == 2 and viewer_id not in (user, other_user), 'VIEWER_AUTH')
    sql('-qc', f"INSERT INTO public.organization_members(org_id,user_id,role,status) VALUES ('{org_a}','{viewer_id}','viewer','active');")

    # Hash committed domain state, not sequences or security logs. Denied calls
    # may generate an audit event; they may not change business records.
    parts = [
        "(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb) FROM public." + t + " t)"
        for t in TABLES
    ]
    def snapshot():
        return query("SELECT md5(jsonb_build_array(" + ",".join(parts) + ")::text)")

    # Genuine separate-tenant worker fixture, used only inside this disposable lab.
    status, foreign = request('/rest/v1/rpc/people_create_worker', other_token,
                              {'p_org_id':org_b,'p_full_name':'Synthetic scope fixture'})
    check(status==200 and isinstance(foreign,str), 'SCOPE_FIXTURE')
    foreign = str(uuid.UUID(foreign))
    scope_cases = [
        ('people_create_time_entry', {'p_worker_id':foreign,'p_work_date':'2026-06-02',
                                     'p_clock_in':'2026-06-02T09:00:00Z','p_clock_out':'2026-06-02T10:00:00Z'}),
        ('people_set_compensation', {'p_worker_id':foreign,'p_pay_type':'hourly','p_hourly_rate':20,
                                     'p_annual_salary':None,'p_effective_from':'2026-06-02'}),
        ('people_set_deduction', {'p_worker_id':foreign,'p_code':'SCOPE_LAB','p_label':'Synthetic',
                                 'p_treatment':'posttax','p_calculation_type':'fixed','p_amount':10}),
    ]
    # Check effective database rejection, not just an HTTP status. No state may change.
    for rpc, args in scope_cases:
        before = snapshot()
        status, obj = request('/rest/v1/rpc/' + rpc, token, dict(args,p_org_id=org_a))
        check(status in (400,409) and isinstance(obj,dict) and obj.get('code')=='23503',
              'WORKER_SCOPE_REJECTION_' + rpc)
        check(snapshot()==before, 'WORKER_SCOPE_MUTATION_' + rpc)
        print('FULL_RPC_WORKER_SCOPE_DENIED_OK ' + rpc, flush=True)

    install_late_barriers(sql, query, check)
    tested = {}
    revocations = []
    def denied(name, actor, args, expected, label):
        before = snapshot()
        status, obj = request('/rest/v1/rpc/' + name, actor, args)
        if actor is None:
            check(status in (401, 403, 404), label + '_ANON_' + name)
        else:
            check(status in (400, 401, 403) and isinstance(obj, dict)
                  and obj.get('message') in expected, label + '_AUTHZ_' + name)
        check(snapshot() == before, label + '_MUTATION_' + name)

    def call(name, table, args, expected, fields=None, existing=None, revoke_args=None):
        check(name in SIGNATURES and name not in tested, 'DUPLICATE_OR_UNKNOWN')
        payload = dict(args, p_org_id=org_a)
        for actor, label in ((other_token, 'CROSS_TENANT'), (viewer_token, 'SAME_TENANT_VIEWER'), (None, 'ANON')):
            denied(name, actor, payload, expected, label)
        status, result = late_positive(name,payload,query,request,check,token,user,org_a,pg,work)
        check(status == 200, 'POSITIVE_' + name)
        if table:
            check(isinstance(result, str), 'RETURN_TYPE_' + name)
            row = str(uuid.UUID(result))
            check(existing is None or row == existing, 'IDENTITY_' + name)
            data = json.loads(query(f"SELECT to_jsonb(t)::text FROM public.{table} t WHERE id='{row}' AND org_id='{org_a}'"))
            for k, v in (fields or {}).items():
                check(data.get(k) == v, 'STATE_' + name + '_' + k)
            code, rows = request('/rest/v1/' + table + '?select=id&id=eq.' + row, other_token)
            check(code == 200 and rows == [], 'RLS_OTHER_' + name)
            code, rows = request('/rest/v1/' + table + '?select=id&id=eq.' + row, token)
            check(code == 200 and rows == [{'id': row}], 'RLS_OWNER_' + name)
        else:
            check(isinstance(result, dict) and isinstance(result.get('capabilities'), dict), 'READINESS_' + name)
            row = result
        tested[name] = True
        revocations.append((name, dict(revoke_args if revoke_args is not None else args, p_org_id=org_a), expected))
        print('FULL_RPC_POSITIVE_DENIAL_RLS_OK ' + name, flush=True)
        return row

    hr = ('hr_write_required',)
    time_write = ('people_time_write_required',)
    pay = ('payroll_write_required',)
    care = ('care_write_required',)
    day = '2026-06-01'
    start, end = day + 'T09:00:00Z', day + 'T10:00:00Z'
    worker = call('people_create_worker','people_workers',{'p_full_name':'Full suite worker'},hr,{'full_name':'Full suite worker'})
    call('people_update_worker','people_workers',{'p_worker_id':worker,'p_full_name':'Updated worker','p_email':None,'p_department':'Lab','p_job_title':'Fixture','p_status':'active'},hr,{'full_name':'Updated worker','status':'active'},worker,{'p_worker_id':worker,'p_full_name':'Revocation probe','p_email':None,'p_department':'Lab','p_job_title':'Fixture','p_status':'active'})
    entry = call('people_create_time_entry','people_time_entries',{'p_worker_id':worker,'p_work_date':day,'p_clock_in':start,'p_clock_out':end},time_write,{'status':'draft'})
    call('people_transition_time_entry','people_time_entries',{'p_entry_id':entry,'p_action':'submit'},time_write+hr,{'status':'submitted'},entry,{'p_entry_id':entry,'p_action':'approve'})
    req = call('people_create_requisition','people_requisitions',{'p_title':'Full suite requisition'},hr,{'status':'open'})
    candidate = call('people_create_candidate','people_candidates',{'p_full_name':'Synthetic candidate'},hr,{'full_name':'Synthetic candidate'})
    status, alternate_candidate = request('/rest/v1/rpc/people_create_candidate',token,{'p_org_id':org_a,'p_full_name':'Alternate disposable candidate'})
    check(status == 200 and isinstance(alternate_candidate,str), 'ALTERNATE_CANDIDATE_FIXTURE')
    alternate_candidate = str(uuid.UUID(alternate_candidate))
    application = call('people_create_application','people_applications',{'p_requisition_id':req,'p_candidate_id':candidate},hr,{'stage':'applied'},revoke_args={'p_requisition_id':req,'p_candidate_id':alternate_candidate})
    call('people_transition_application','people_applications',{'p_application_id':application,'p_next_stage':'screening'},hr,{'stage':'screening'},application,{'p_application_id':application,'p_next_stage':'interview'})
    call('people_set_compensation','people_compensation',{'p_worker_id':worker,'p_pay_type':'hourly','p_hourly_rate':20,'p_annual_salary':None,'p_effective_from':day},pay,{'hourly_rate':20},revoke_args={'p_worker_id':worker,'p_pay_type':'hourly','p_hourly_rate':21,'p_annual_salary':None,'p_effective_from':'2026-06-02'})
    call('people_set_deduction','people_deductions',{'p_worker_id':worker,'p_code':'LAB','p_label':'Synthetic deduction','p_treatment':'posttax','p_calculation_type':'fixed','p_amount':10},pay,{'amount':10},revoke_args={'p_worker_id':worker,'p_code':'LAB','p_label':'Synthetic deduction','p_treatment':'posttax','p_calculation_type':'fixed','p_amount':11})
    schedule = call('payroll_create_schedule','payroll_schedules',{'p_name':'Full suite weekly','p_frequency':'weekly'},pay,{'frequency':'weekly'},revoke_args={'p_name':'Full suite alternate schedule','p_frequency':'weekly'})
    run = call('payroll_create_run','payroll_runs',{'p_schedule_id':schedule,'p_period_start':day,'p_period_end':'2026-06-07','p_pay_date':'2026-06-08'},pay,{'status':'draft'},revoke_args={'p_schedule_id':schedule,'p_period_start':'2026-06-08','p_period_end':'2026-06-14','p_pay_date':'2026-06-15'})
    call('payroll_upsert_line','payroll_run_lines',{'p_run_id':run,'p_worker_id':worker,'p_regular_hours':40,'p_overtime_hours':0,'p_hourly_rate':20,'p_overtime_multiplier':1.5,'p_salary_period_amount':None,'p_pretax_deductions':0,'p_taxes_withheld':0,'p_posttax_deductions':0},pay,{'gross_pay':800,'net_pay':800})
    w4 = call('payroll_record_federal_w4_election','payroll_federal_w4_elections',{'p_worker_id':worker,'p_form_year':2026,'p_filing_status':'single_or_married_filing_separately','p_effective_from':day,'p_source_evidence_hash':hashlib.sha256(b'isolated synthetic W4').hexdigest()},pay,{'worker_id':worker,'form_year':2026},revoke_args={'p_worker_id':worker,'p_form_year':2026,'p_filing_status':'single_or_married_filing_separately','p_effective_from':'2026-06-02','p_source_evidence_hash':hashlib.sha256(b'alternate isolated synthetic W4').hexdigest()})
    tax_args = {'p_run_id':run,'p_worker_id':worker}
    tax = call('payroll_determine_us_federal_2026','payroll_tax_determinations',tax_args,pay,{'w4_election_id':w4,'run_id':run,'worker_id':worker},revoke_args=dict(tax_args,p_ytd_social_security_wages=100,p_ytd_evidence_hash=hashlib.sha256(b'isolated alternate YTD').hexdigest()))
    before = snapshot()
    status, again = request('/rest/v1/rpc/payroll_determine_us_federal_2026',token,dict(tax_args,p_org_id=org_a))
    check(status == 200 and again == tax and snapshot() == before, 'TAX_IDEMPOTENCY')
    print('FULL_RPC_FEDERAL_DETERMINATION_IDEMPOTENCY_OK', flush=True)
    call('payroll_transition_run','payroll_runs',{'p_run_id':run,'p_action':'calculate'},pay+('payroll_approve_required',),{'status':'calculated'},run,{'p_run_id':run,'p_action':'approve'})
    participant = call('care_create_participant','care_people',{'p_display_name':'Full suite participant','p_eligibility_status':'eligible'},care,{'eligibility_status':'eligible'})
    caregiver = call('care_create_caregiver','care_caregivers',{'p_full_name':'Synthetic caregiver','p_worker_id':worker,'p_authorization_status':'authorized','p_certification_status':'verified','p_certification_expires_on':'2026-12-31'},care,{'authorization_status':'authorized'})
    plan = call('care_create_plan','care_plans',{'p_participant_id':participant,'p_caregiver_id':caregiver,'p_name':'Synthetic plan','p_start_date':day,'p_end_date':'2026-12-31','p_authorized_minutes_per_week':600},care,{'status':'active'})
    care_entry = call('care_create_time_entry','care_time_entries',{'p_plan_id':plan,'p_work_date':day,'p_started_at':start,'p_ended_at':end},care,{'minutes':60,'status':'draft'},revoke_args={'p_plan_id':plan,'p_work_date':day,'p_started_at':day+'T11:00:00Z','p_ended_at':day+'T12:00:00Z'})
    call('care_transition_time_entry','care_time_entries',{'p_entry_id':care_entry,'p_action':'submit'},care+('care_approve_required',),{'status':'submitted'},care_entry,{'p_entry_id':care_entry,'p_action':'approve'})
    call('care_get_capability_readiness',None,{},('care_read_required',))

    check(set(tested) == set(SIGNATURES), 'POSITIVE_COVERAGE')
    print('FULL_RPC_POSITIVE_COVERAGE=22', flush=True)
    print('FULL_RPC_LATE_AUTHORITY_SERIALIZATION_COVERAGE=22/22', flush=True)
    for rpc, signature in SIGNATURES.items():
        sql('-qc', f'DROP FUNCTION public.atlas_777_late_{rpc}({signature});')
    sql('-qc', "NOTIFY pgrst, 'reload schema';")
    sql('-qc', f"UPDATE public.organization_members SET status='suspended' WHERE org_id='{org_a}' AND user_id='{user}';")
    for name, args, expected in revocations:
        denied(name, token, args, expected, 'COMMITTED_REVOCATION')
        print('FULL_RPC_COMMITTED_REVOCATION_OK ' + name, flush=True)
    check(len(revocations) == 22, 'REVOCATION_COVERAGE')
    # Strict revocation ordering: an independently blocked business request
    # must not commit a mutation after membership revocation has committed.
    # This is ONE concurrent case, not all-22 concurrency coverage.
    sql('-qc', f"UPDATE public.organization_members SET status='active' WHERE org_id='{org_a}' AND user_id='{user}';")
    name = 'atlas_777_lock_' + uuid.uuid4().hex[:12]
    holder = subprocess.Popen(
        ['psql','-X','-Atq','--no-password','-v','ON_ERROR_STOP=1'],
        env=dict(pg,PGAPPNAME=name),cwd=work,text=True,
        stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def wait_for(statement):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            found = query(statement)
            if found:
                return found
            time.sleep(0.1)
        return None
    before = snapshot()
    with ThreadPoolExecutor(max_workers=1) as executor:
        future = None
        try:
            holder.stdin.write(f"BEGIN; SELECT id FROM public.payroll_runs WHERE id='{run}' FOR UPDATE;\n")
            holder.stdin.flush()
            pid = wait_for(f"SELECT pid FROM pg_stat_activity WHERE application_name='{name}' AND state='idle in transaction'")
            check(pid is not None and pid.isdigit(), 'CONCURRENT_HOLDER_READY')
            args = dict(p_org_id=org_a,p_run_id=run,p_worker_id=worker,p_regular_hours=41,p_overtime_hours=0,p_hourly_rate=20,p_overtime_multiplier=1.5,p_salary_period_amount=None,p_pretax_deductions=0,p_taxes_withheld=0,p_posttax_deductions=0)
            future = executor.submit(request,'/rest/v1/rpc/payroll_upsert_line',token,args)
            waiter = wait_for(f"SELECT pid FROM pg_stat_activity WHERE {int(pid)}=ANY(pg_blocking_pids(pid)) LIMIT 1")
            check(waiter is not None, 'CONCURRENT_REQUEST_NOT_OBSERVED')
            # If the authority instead serializes revocation behind in-flight
            # work, this scenario must be classified separately, not falsely pass.
            sql('-qc', f"SET lock_timeout='2s'; UPDATE public.organization_members SET status='suspended' WHERE org_id='{org_a}' AND user_id='{user}';")
            check(query(f"SELECT status FROM public.organization_members WHERE org_id='{org_a}' AND user_id='{user}'") == 'suspended', 'CONCURRENT_REVOCATION_NOT_COMMITTED')
            print('FULL_RPC_CONCURRENT_REVOCATION_COMMITTED_BEFORE_RELEASE', flush=True)
        finally:
            if holder.poll() is None:
                try:
                    holder.stdin.write("ROLLBACK;\n\\q\n")
                    holder.stdin.flush()
                    holder.wait(timeout=3)
                except (OSError,subprocess.TimeoutExpired):
                    holder.kill()
                    holder.wait()
            holder.stdin.close()
        status, obj = future.result(timeout=16)
    check(status in (400,401,403) and isinstance(obj,dict) and obj.get('message')=='payroll_write_required' and snapshot()==before, 'CONCURRENT_PAYROLL_MUTATION_OR_UNCLASSIFIED_DENIAL')
    print('FULL_RPC_CONCURRENT_PAYROLL_REVOCATION_OK', flush=True)

    # Report effective permissions, never hide a remaining default ACL.
    tables = ','.join("'" + t + "'" for t in TABLES)
    bad = query("""
        SELECT coalesce(string_agg(c.relname,',' ORDER BY c.relname),'') FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname IN (""" + tables + """)
        AND (NOT c.relrowsecurity OR has_table_privilege('anon',c.oid,'TRUNCATE')
          OR has_table_privilege('authenticated',c.oid,'TRUNCATE'))
        """)
    if bad:
        print('FULL_RPC_DOMAIN_TABLE_ACL_REVIEW_REQUIRED ' + bad, flush=True)
    check(not bad, 'DOMAIN_TABLE_ACL')
    # D019: explicit effective privileges, 16 tables x 2 roles x 7 privileges.
    # Missing tables, disabled RLS or unexpected grants fail closed.
    acl_count = query("""
        WITH expected_tables(table_name) AS (
          SELECT unnest(ARRAY[""" + tables + """]::text[])
        ), roles(role_name) AS (VALUES ('anon'),('authenticated')),
        privileges(privilege_name) AS (
          VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),
                 ('TRUNCATE'),('REFERENCES'),('TRIGGER')
        )
        SELECT count(*) FROM expected_tables t
        CROSS JOIN roles r CROSS JOIN privileges p
        LEFT JOIN pg_namespace n ON n.nspname='public'
        LEFT JOIN pg_class c ON c.relnamespace=n.oid
          AND c.relname=t.table_name AND c.relkind IN ('r','p')
        WHERE c.oid IS NOT NULL AND c.relrowsecurity
          AND has_table_privilege(r.role_name,c.oid,p.privilege_name)
            = (r.role_name='authenticated' AND p.privilege_name='SELECT')
        """)
    check(acl_count == '224', 'DOMAIN_TABLE_ACL_MATRIX_' + acl_count)
    print('FULL_RPC_DOMAIN_TABLE_ACL_MATRIX_OK=224/224', flush=True)
    print('FULL_RPC_22_COMMITTED_REVOCATION_AND_CATALOG_OK; FULL_CONCURRENCY_AND_INTEGRATION_REMAIN_OPEN', flush=True)
    run_remaining_concurrency(query, sql, request, check, snapshot,
                              revocations, token, user, org_a, pg, work)
    run_remaining_concurrency(query, sql, request, check, snapshot,
                              revocations, token, user, org_a, pg, work, policy=True)
    print('FULL_RPC_CONCURRENCY_MATRIX_COMPLETE; INTEGRATION_REMAINS_OPEN', flush=True)
