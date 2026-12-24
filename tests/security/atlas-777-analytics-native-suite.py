"""Replay the exact Dashboard PR SQL in the existing disposable native stack.

No production endpoint, alternate backend, credentials, or workflow. The
bootstrap has already verified native Auth, PG17, and recovered Foundation.
"""
import hashlib
from pathlib import Path
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

DASHBOARD_SHA = 'af078d5b409f1cab3941a4edb2bb68bc32127e48'
SOURCES = {
    'supabase/migrations/20260929150000_atlas_business_analytics_core.sql': '7123f7a15ca4344d4bda389d9b3194dbfc207a9e',
    'supabase/migrations/20261218190000_atlas_analytics_tenant_integrity.sql': '66ba0f60b4f8e91c3a331acf0d9e282e5144e207',
    'tests/security/atlas-777-analytics-tenant-integrity.sql': '7c1fb727f76628ddd86fc8a0325cbbb8ea86e205',
}
TABLES = (
    'analytics_source_registry', 'analytics_metric_definitions',
    'analytics_observations', 'analytics_dashboard_definitions', 'analytics_alert_rules',
)


def run_analytics_suite(sql, request, require, token, other_token, user, other_user, pg, work, root):
    def check(condition, marker):
        require(condition, 'P0_ANALYTICS_' + marker)

    def query(statement):
        return sql('-Atqc', statement, capture=True).strip()

    check(pg.get('PGHOST') == '127.0.0.1' and pg.get('PGPORT') == '54322'
          and pg.get('PGDATABASE') == 'postgres', 'NOT_ISOLATED')
    check(170000 <= int(query('show server_version_num')) < 180000, 'NOT_PG17')
    check(query('show transaction_isolation') == 'read committed', 'ISOLATION')
    user, other_user = str(uuid.UUID(user)), str(uuid.UUID(other_user))
    check(user != other_user, 'DISTINCT_USERS')
    for actor, identity in ((token,user), (other_token,other_user)):
        status, obj = request('/auth/v1/user', actor)
        check(status == 200 and isinstance(obj,dict) and obj.get('id') == identity, 'NATIVE_AUTH')
    target = Path(work) / 'dashboard-replay'
    target.mkdir()
    paths = []
    for path, expected in SOURCES.items():
        raw = subprocess.run(['git','show',DASHBOARD_SHA + ':' + path],
                             cwd=root, check=True, stdout=subprocess.PIPE).stdout
        actual = hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()
        check(actual == expected, 'SOURCE_BLOB_MISMATCH')
        dest = target / Path(path).name
        dest.write_bytes(raw)
        paths.append(dest)
        print('ANALYTICS_SOURCE', DASHBOARD_SHA, expected, hashlib.sha256(raw).hexdigest(), path, flush=True)
    # The first migration is historical; the second has its own transaction.
    sql('-1','-f',str(paths[0]))
    sql('-f',str(paths[1]))
    sql('-v','isolated_lab=atlas777_native','-v','actor_a='+user,
        '-v','actor_b='+other_user,'-f',str(paths[2]))

    # Fresh disposable orgs, separate from the SQL rollback test and Foundation
    # fixtures. Verify the actual REST JWT/RLS boundary and committed revocation.
    oa, ob, ma, mb = (str(uuid.uuid4()) for _ in range(4))
    sql('-qc', f"""INSERT INTO public.organizations(id,name,created_by) VALUES
        ('{oa}','Analytics REST lab A','{user}'),('{ob}','Analytics REST lab B','{other_user}');
        INSERT INTO public.organization_members(org_id,user_id,role,status) VALUES
        ('{oa}','{user}','owner','active'),('{ob}','{other_user}','owner','active');
        INSERT INTO public.analytics_metric_definitions(id,org_id,metric_key,name,category,description,unit,created_by) VALUES
        ('{ma}','{oa}','lab','Metric A','test','Disposable fixture','count','{user}'),
        ('{mb}','{ob}','lab','Metric B','test','Disposable fixture','count','{other_user}');
        NOTIFY pgrst, 'reload schema';""")
    def route(table, org):
        return '/rest/v1/' + table + '?select=id&org_id=eq.' + org

    for _ in range(15):
        status, rows = request(route('analytics_metric_definitions',oa), token)
        if status == 200:
            break
        time.sleep(1)
    check(status == 200 and rows == [{'id':ma}], 'REST_OWNER_READ')
    check(request(route('analytics_metric_definitions',ob),token) == (200,[]), 'REST_CROSS_READ_A')
    check(request(route('analytics_metric_definitions',oa),other_token) == (200,[]), 'REST_CROSS_READ_B')
    check(request(route('analytics_metric_definitions',ob),other_token) == (200,[{'id':mb}]), 'REST_OTHER_OWNER')
    check(request(route('analytics_metric_definitions',oa), 'invalid.jwt.signature')[0] in (401,403), 'INVALID_TOKEN')
    check(request(route('analytics_metric_definitions',oa))[0] in (401,403), 'ANON')
    body = {'org_id':oa,'metric_id':ma,'name':'Authorized REST rule','comparator':'gt',
            'threshold':1,'created_by':user,'updated_by':user}
    path = '/rest/v1/analytics_alert_rules'
    code, rows = request(path,token,body,prefer='return=representation')
    check(code == 201 and isinstance(rows,list) and len(rows) == 1, 'REST_ALLOWED_WRITE')
    code, err = request(path,token,dict(body, metric_id=mb),prefer='return=representation')
    check(code in (400,409) and isinstance(err,dict) and err.get('code') == '23503', 'REST_CROSS_METRIC_FK')
    code, err = request(path,other_token,body,prefer='return=representation')
    check(code in (401,403) and isinstance(err,dict) and err.get('code') == '42501', 'REST_CROSS_WRITE')

    def snapshot():
        parts = ["(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb) FROM public."+
                 table+" t WHERE org_id IN ('"+oa+"','"+ob+"'))" for table in TABLES]
        return query("SELECT md5(jsonb_build_array("+",".join(parts)+")::text)")
    before = snapshot()
    membership = f"org_id='{oa}' AND user_id='{user}'"
    sql('-qc', f"UPDATE public.organization_members SET status='suspended' WHERE {membership};")
    check(query(f"SELECT status FROM public.organization_members WHERE {membership}") == 'suspended', 'COMMITTED_REVOCATION_STATUS')
    for table in TABLES:
        check(request(route(table,oa),token) == (200,[]), 'COMMITTED_READ_REVOKED_'+table)
    status, obj = request(path,token,dict(body,name='Revoked REST rule'),prefer='return=representation')
    check(status in (401,403) and isinstance(obj,dict) and obj.get('code') == '42501'
          and snapshot() == before, 'COMMITTED_WRITE_REVOKED')
    print('ANALYTICS_NATIVE_REST_JWT_COMMITTED_REVOCATION_OK', flush=True)

    # Concurrency: observe the actual REST backend blocked by a separate SQL
    # session, commit revocation, then release the blocker. No generic error
    # or timeout is a passing denial. Preserve the existing fail-closed gate.
    sql('-qc', f"UPDATE public.organization_members SET status='active' WHERE {membership};")
    app = 'atlas_777_analytics_' + uuid.uuid4().hex[:12]
    holder = subprocess.Popen(['psql','-X','-Atq','--no-password','-v','ON_ERROR_STOP=1'],
                              env=dict(pg,PGAPPNAME=app),cwd=work,text=True,
                              stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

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
            holder.stdin.write('BEGIN; LOCK TABLE public.analytics_alert_rules IN SHARE MODE;\n')
            holder.stdin.flush()
            pid = wait_for(f"SELECT pid FROM pg_stat_activity WHERE application_name='{app}' AND state='idle in transaction'")
            check(pid is not None and pid.isdigit(), 'CONCURRENT_HOLDER')
            future = executor.submit(request,path,token,dict(body,name='Concurrent revoked REST rule'),prefer='return=representation')
            blocked = (f"SELECT pid FROM pg_stat_activity WHERE {int(pid)}=ANY(pg_blocking_pids(pid)) "
                       "AND strpos(query,'analytics_alert_rules')>0 AND wait_event_type='Lock' LIMIT 1")
            waiter = wait_for(blocked)
            check(waiter is not None and waiter.isdigit() and not future.done(), 'CONCURRENT_WAITER')
            sql('-qc', f"SET lock_timeout='2s'; UPDATE public.organization_members SET status='suspended' WHERE {membership};")
            check(query(f"SELECT status FROM public.organization_members WHERE {membership}") == 'suspended', 'CONCURRENT_REVOCATION_COMMITTED')
            check(query(blocked) == waiter and not future.done(), 'CONCURRENT_RELEASE_ORDER')
        finally:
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
    unchanged = snapshot() == before
    code = obj.get('code') if isinstance(obj,dict) else None
    print(f'ANALYTICS_NATIVE_CONCURRENT http={status} rls_denial={code == "42501"} state_unchanged={unchanged}', flush=True)
    check(status in (401,403) and code == '42501' and unchanged, 'CONCURRENT_MUTATION_OR_UNCLASSIFIED_DENIAL')
    print('ANALYTICS_NATIVE_CONCURRENT_MEMBERSHIP_REVOCATION_OK', flush=True)
