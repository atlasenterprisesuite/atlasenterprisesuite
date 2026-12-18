#!/usr/bin/env python3
"""Disposable, official Supabase Auth/PG17 acquisition and Foundation replay.
Never claims RPC certification. Only run on an ephemeral GitHub-hosted runner.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

VERSION = '3.4.0'
ARCHIVE_SHA256 = 'd82f8fc8a1611c45b9422b10378f61df614325f7e25624acda3704544513d6ac'
RELEASE = 'https://github.com/supabase/cli/releases/download/v3.4.0/supabase_3.4.0_linux_amd64.tar.gz'
PREFIX = 'tests/security/recovered/'
MANIFEST = PREFIX + 'foundation-recovery-20261128.sha256'
MANIFEST_SHA256 = 'fa265cd1fdfb08692a2072f667eb56a58953c8d27f499381707926cc37878999'
API_PORT, DB_PORT = 54321, 54322


def require(condition, marker):
    if not condition:
        raise RuntimeError(marker)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def manifest(root):
    require(digest(root / MANIFEST) == MANIFEST_SHA256, 'P0_MANIFEST_SHA256_MISMATCH')
    entries = []
    for line in (root / MANIFEST).read_text().splitlines():
        m = re.fullmatch(r'([0-9a-f]{64})  (tests/security/recovered/\d{14}_[a-z0-9_]+\.sql)', line)
        require(m is not None, 'P0_MANIFEST_FORMAT')
        h, name = m.groups()
        entries.append((h, name))
    names = [n for _, n in entries]
    require(len(names) == len(set(names)) == 13 and names == sorted(names), 'P0_MANIFEST_COVERAGE_ORDER')
    for h, name in entries:
        path = root / name
        require(path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root.resolve()), 'P0_SOURCE_PATH')
        require(digest(path) == h, 'P0_SOURCE_HASH_MISMATCH')
    return entries


def endpoints(status):
    api = urllib.parse.urlsplit(status.get('API_URL', ''))
    db = urllib.parse.urlsplit(status.get('DB_URL', ''))
    require(api.scheme == 'http' and api.hostname in ('localhost', '127.0.0.1') and api.port == API_PORT and api.path in ('', '/') and not (api.username or api.password or api.query or api.fragment), 'P0_API_NOT_ISOLATED')
    require(db.scheme in ('postgresql', 'postgres') and db.hostname in ('localhost', '127.0.0.1') and db.port == DB_PORT and db.path == '/postgres' and db.username == 'postgres' and db.password and not (db.query or db.fragment), 'P0_DB_NOT_ISOLATED')
    key = status.get('PUBLISHABLE_KEY') or status.get('ANON_KEY')
    require(isinstance(key, str) and bool(key), 'P0_NO_LOCAL_PUBLIC_KEY')
    return 'http://127.0.0.1:54321', urllib.parse.unquote(db.password), key


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and sys.platform == 'linux', 'P0_EPHEMERAL_HOSTED_RUNNER_REQUIRED')
    root = Path(os.environ['GITHUB_WORKSPACE']).resolve()
    entries = manifest(root)
    with tempfile.TemporaryDirectory(prefix='atlas-777-native-', dir=os.environ['RUNNER_TEMP']) as d:
        work = Path(d)
        (work / 'home').mkdir()
        (work / 'supabase').mkdir()
        env = {'PATH': os.environ['PATH'], 'HOME': str(work / 'home'), 'CI': 'true', 'SUPABASE_TELEMETRY_DISABLED': 'true'}
        project = 'atlas-777-native-' + uuid.uuid4().hex[:12]
        (work / 'supabase/config.toml').write_text(f'''project_id = "{project}"
[api]
enabled = true
port = 54321
schemas = ["public"]
[db]
port = 54322
major_version = 17
[db.migrations]
enabled = false
[db.seed]
enabled = false
[auth]
enabled = true
site_url = "http://127.0.0.1:3000"
enable_signup = true
enable_anonymous_sign_ins = false
[auth.email]
enable_signup = true
enable_confirmations = false
[auth.sms]
enable_signup = false
''')
        archive = work / 'cli.tar.gz'
        subprocess.run(['curl', '--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--retry', '2', '--max-time', '180', '--output', str(archive), RELEASE], check=True, env=env, cwd=work)
        require(digest(archive) == ARCHIVE_SHA256, 'P0_CLI_SHA256_MISMATCH')
        binary = work / 'supabase-cli'
        with tarfile.open(archive) as t:
            members = [m for m in t.getmembers() if m.isfile() and Path(m.name).name == 'supabase']
            require(len(members) == 1, 'P0_CLI_ARCHIVE_FORMAT')
            with t.extractfile(members[0]) as f, binary.open('wb') as out:
                out.write(f.read())
        binary.chmod(0o700)
        def cli(*args, capture=False):
            return subprocess.run([str(binary), *args], check=True, cwd=work, env=env, text=True, stdout=subprocess.PIPE if capture else subprocess.DEVNULL, stderr=subprocess.DEVNULL).stdout
        require(re.fullmatch(r'v?' + re.escape(VERSION), cli('--version', capture=True).strip()) is not None, 'P0_CLI_VERSION_MISMATCH')
        cli('start', '--help', capture=True)
        cli('status', '--help', capture=True)
        cli('stop', '--help', capture=True)
        print('NATIVE_CLI_ARCHIVE_SHA256_OK', flush=True)
        try:
            cli('start', '-x', 'realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor')
            for suffix, expected in [('db', 'postgres:17.12.0.002'), ('auth', 'gotrue:v2.198.0')]:
                image = subprocess.run(['docker', 'inspect', '--format', '{{.Config.Image}} {{.Image}}', 'supabase_' + suffix + '_' + project], check=True, env=env, cwd=work, text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout.strip()
                tag, image_id = image.split()
                require(tag.endswith('/' + expected) and re.fullmatch(r'sha256:[0-9a-f]{64}', image_id) is not None, 'P0_NATIVE_IMAGE_VERSION')
                print('NATIVE_IMAGE ' + suffix + ' ' + tag + ' ' + image_id, flush=True)
            status = json.loads(cli('status', '-o', 'json', capture=True))
            api, password, public_key = endpoints(status)
            pg = dict(env, PGHOST='127.0.0.1', PGPORT=str(DB_PORT), PGUSER='postgres', PGDATABASE='postgres', PGPASSWORD=password, PGCONNECT_TIMEOUT='10')
            def sql(*args, capture=False):
                return subprocess.run(['psql', '-X', '--no-password', '-v', 'ON_ERROR_STOP=1', *args], check=True, env=pg, cwd=work, text=True, stdout=subprocess.PIPE if capture else None).stdout
            v = int(sql('-Atqc', 'show server_version_num', capture=True).strip())
            require(170000 <= v < 180000, 'P0_POSTGRES_MAJOR_MISMATCH')
            proof = sql('-Atqc', "SELECT (to_regprocedure('auth.uid()') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('auth.users') AND c.relrowsecurity AND pg_get_userbyid(c.relowner)='supabase_auth_admin'))::int", capture=True).strip()
            require(proof == '1', 'P0_NATIVE_AUTH_CATALOG')
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
            def request(path, token=None, body=None, prefer=None):
                headers = {'apikey': public_key, 'Content-Type': 'application/json'}
                if prefer is not None:
                    headers['Prefer'] = prefer
                if token is not None:
                    headers['Authorization'] = 'Bearer ' + token
                req = urllib.request.Request(api + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
                try:
                    with opener.open(req, timeout=15) as r:
                        return r.status, json.load(r)
                except urllib.error.HTTPError as e:
                    try:
                        payload = json.loads(e.read(65536))
                    except (ValueError, OSError):
                        payload = None
                    return e.code, payload if isinstance(payload, dict) else None
            code, auth = request('/auth/v1/signup', body={'email': 'atlas-foundation-' + uuid.uuid4().hex + '@example.com', 'password': secrets.token_urlsafe(32)})
            require(code in (200, 201) and isinstance(auth, dict), 'P0_NATIVE_AUTH_SIGNUP')
            token = auth.get('access_token')
            user = str(uuid.UUID(auth['user']['id']))
            require(isinstance(token, str) and token.count('.') == 2, 'P0_NATIVE_AUTH_JWT')
            code, obj = request('/auth/v1/user', token)
            require(code == 200 and isinstance(obj, dict) and obj.get('id') == user, 'P0_NATIVE_AUTH_USER')
            require(sql('-Atqc', "SELECT EXISTS (SELECT 1 FROM auth.sessions WHERE user_id='" + user + "'::uuid)::int", capture=True).strip() == '1', 'P0_NATIVE_AUTH_SESSION')
            sql('-qc', "CREATE FUNCTION public.atlas_777_native_auth_probe() RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,auth AS $$ SELECT auth.uid() $$; REVOKE ALL ON FUNCTION public.atlas_777_native_auth_probe() FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.atlas_777_native_auth_probe() TO authenticated; NOTIFY pgrst, 'reload schema';")
            path = '/rest/v1/rpc/atlas_777_native_auth_probe'
            for _ in range(15):
                code, obj = request(path, token, {})
                if code == 200:
                    break
                time.sleep(1)
            require(code == 200 and obj == user, 'P0_NATIVE_AUTH_UID_VIA_REST')
            require(request(path, 'invalid.jwt.signature', {})[0] in (401, 403), 'P0_INVALID_TOKEN_ACCEPTED')
            require(request(path, body={})[0] in (401, 403), 'P0_ANON_AUTH_PROBE_ACCEPTED')
            sql('-qc', "DROP FUNCTION public.atlas_777_native_auth_probe(); NOTIFY pgrst, 'reload schema';")
            print(f'NATIVE_AUTH_POSITIVE_AND_NEGATIVE_OK PG_VERSION={v} SHA={os.environ.get("GITHUB_SHA", "unknown")}', flush=True)
            for expected, name in entries:
                require(digest(root / name) == expected, 'P0_SOURCE_CHANGED_BEFORE_REPLAY')
                print('REPLAY_START ' + name, flush=True)
                sql('-f', str(root / name))
                print('REPLAY_OK ' + name, flush=True)
            # Report native default ACLs and explicit table ACL provenance before applying
            # a narrow, lab-only candidate. Never modify recovered historical sources.
            sql('-c', """SELECT pg_get_userbyid(d.defaclrole) AS owner,
                COALESCE(n.nspname,'<global>') AS schema, x.privilege_type,
                CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END AS grantee
                FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
                CROSS JOIN LATERAL aclexplode(d.defaclacl) x
                WHERE d.defaclobjtype='r' AND x.privilege_type='TRUNCATE'
                ORDER BY 1,2,4;""")
            sql('-c', """SELECT c.relname, pg_get_userbyid(x.grantor) AS grantor,
                CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END AS grantee
                FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) x
                WHERE c.oid IN ('public.organizations'::regclass,'public.organization_modules'::regclass,
                'public.organization_members'::regclass,'public.identity_permissions'::regclass,
                'public.identity_role_permissions'::regclass,'public.organization_role_permissions'::regclass,
                'public.audit_logs'::regclass) AND x.privilege_type='TRUNCATE' ORDER BY 1,2,3;""")
            sql('-c', """BEGIN;
                CREATE TEMP TABLE atlas_777_acl_before ON COMMIT DROP AS
                SELECT c.oid AS relation_id, x.grantor, x.grantee, x.privilege_type, x.is_grantable
                FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) x
                WHERE c.oid IN ('public.organizations'::regclass,'public.organization_modules'::regclass,
                'public.organization_members'::regclass,'public.identity_permissions'::regclass,
                'public.identity_role_permissions'::regclass,'public.organization_role_permissions'::regclass,
                'public.audit_logs'::regclass);
                REVOKE TRUNCATE ON TABLE public.organizations, public.organization_modules,
                public.organization_members, public.identity_permissions, public.identity_role_permissions,
                public.organization_role_permissions, public.audit_logs FROM PUBLIC, anon, authenticated;
                DO $acl$
                BEGIN
                  IF EXISTS (
                    SELECT 1 FROM (SELECT DISTINCT relation_id FROM atlas_777_acl_before) r
                    WHERE has_table_privilege('anon',r.relation_id,'TRUNCATE')
                       OR has_table_privilege('authenticated',r.relation_id,'TRUNCATE')
                  ) THEN RAISE EXCEPTION 'P0_LAB_ACL_INHERITED_TRUNCATE_REMAINS'; END IF;
                  IF EXISTS (
                    WITH after_acl AS (
                      SELECT c.oid AS relation_id,x.grantor,x.grantee,x.privilege_type,x.is_grantable
                      FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) x
                      WHERE c.oid IN (SELECT DISTINCT relation_id FROM atlas_777_acl_before)
                    ), before_other AS (
                      SELECT * FROM atlas_777_acl_before WHERE privilege_type<>'TRUNCATE'
                    ), after_other AS (
                      SELECT * FROM after_acl WHERE privilege_type<>'TRUNCATE'
                    )
                    (SELECT * FROM before_other EXCEPT SELECT * FROM after_other)
                    UNION ALL
                    (SELECT * FROM after_other EXCEPT SELECT * FROM before_other)
                  ) THEN RAISE EXCEPTION 'P0_LAB_ACL_UNRELATED_PRIVILEGE_CHANGED'; END IF;
                END $acl$;
                COMMIT;""")
            print('LAB_ONLY_TRUNCATE_ACL_CANDIDATE_CHECKED; original preflight follows', flush=True)
            for name in ['atlas-777-foundation-preflight.sql', 'atlas-777-people-real-dependencies.sql', 'atlas-777-privileged-function-contract.sql']:
                sql('-f', str(root / 'tests/security' / name))
            print('FOUNDATION_CATALOG_GATES_OK; 22_RPC_TRANSACTIONAL_CERTIFICATION_STILL_REQUIRED', flush=True)
            # First real domain slice. Source identities pinned to the inspected Git blobs.
            # This is NOT the historical 22-RPC certification.
            domain_sources = [
                ('20260923201500_atlas_people_core.sql', '97dad3249fdb5af7a3ef66315f72c00e3bac142c'),
                ('20260923203000_atlas_payroll_core.sql', 'a55bc53ce2586d0235c6e09cc486076df3ddd666'),
                ('20261004190000_atlas_payroll_control_plane.sql', 'd755b05470e9b10cfb9b398e38841c1e3ae5fe8d'),
                ('20261004195000_atlas_people_payroll_least_privilege.sql', '17a7420c92dcfc432b50e06ed89344b50ef5245a'),
                ('20261004203000_atlas_payroll_us_federal_tax_2026.sql', '8d475a708e8b54aae1639478dd965c7328c96cb2'),
                ('20261004204500_atlas_payroll_us_federal_determination_persistence.sql', '5be4b0494c11afe4384511278a3ee8c64b05a78f'),
                ('20261007081500_atlas_care_core.sql', '9e89d1df90955b95a3d665aa316bc2753176c79f'),
            ]
            for filename, expected_blob in domain_sources:
                source = root / 'supabase/migrations' / filename
                require(source.is_file() and not source.is_symlink() and source.resolve().is_relative_to(root), 'P0_DOMAIN_SOURCE_PATH')
                raw = source.read_bytes()
                blob = hashlib.sha1(b'blob ' + str(len(raw)).encode() + bytes(1) + raw).hexdigest()
                require(blob == expected_blob, 'P0_DOMAIN_SOURCE_BLOB_MISMATCH')
                print('DOMAIN_SOURCE_SHA256 ' + filename + ' ' + hashlib.sha256(raw).hexdigest(), flush=True)
                sql('-1', '-f', str(source))
            repair = root / 'tests/security/atlas-777-domain-scope-repair-candidate.sql'
            require(repair.is_file() and not repair.is_symlink() and repair.resolve().is_relative_to(root), 'P0_DOMAIN_REPAIR_PATH')
            repair_raw = repair.read_bytes()
            require(hashlib.sha1(b'blob ' + str(len(repair_raw)).encode() + bytes(1) + repair_raw).hexdigest() == '045545975a79190c679b4eaee359535fd8e5471e', 'P0_DOMAIN_REPAIR_BLOB_MISMATCH')
            print('DOMAIN_SCOPE_REPAIR_SHA256 ' + hashlib.sha256(repair_raw).hexdigest(), flush=True)
            sql('-1', '-f', str(repair))
            # Verify catalog count, not the stale historical advisor total.
            count = sql('-Atqc', """SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                WHERE n.nspname='public' AND p.prosecdef
                  AND p.proname ~ '^(people|payroll|care)_'
                  AND has_function_privilege('authenticated',p.oid,'EXECUTE')""", capture=True).strip()
            require(count == '22', 'P0_DOMAIN_RPC_INVENTORY_CHANGED')
            print('DOMAIN_CORE_RPC_COUNT=22; exact signature and behavioral tests follow', flush=True)
            sql('-qc', "NOTIFY pgrst, 'reload schema';")
            code, second = request('/auth/v1/signup', body={'email': 'atlas-domain-' + uuid.uuid4().hex + '@example.com', 'password': secrets.token_urlsafe(32)})
            require(code in (200, 201) and isinstance(second, dict), 'P0_SECOND_AUTH_SIGNUP')
            other_token = second.get('access_token')
            other_user = str(uuid.UUID(second['user']['id']))
            require(isinstance(other_token,str) and other_token.count('.')==2 and other_user!=user, 'P0_SECOND_AUTH_JWT')
            org_a, org_b = str(uuid.uuid4()), str(uuid.uuid4())
            # IDs come exclusively from native Auth or uuid.uuid4; all rows are disposable fixtures.
            sql('-qc', f"""INSERT INTO public.organizations(id,name,created_by) VALUES
                ('{org_a}','Synthetic A','{user}'),('{org_b}','Synthetic B','{other_user}');
                INSERT INTO public.organization_members(org_id,user_id,role,status) VALUES
                ('{org_a}','{user}','owner','active'),('{org_b}','{other_user}','owner','active');""")
            cases = [
                ('people_create_worker','people_workers',{'p_full_name':'Synthetic worker'}),
                ('payroll_create_schedule','payroll_schedules',{'p_name':'Synthetic schedule','p_frequency':'weekly'}),
                ('care_create_participant','care_people',{'p_display_name':'Synthetic participant'}),
            ]
            for rpc, table, args in cases:
                route = '/rest/v1/rpc/' + rpc
                body_a = dict(args,p_org_id=org_a)
                body_b = dict(args,p_org_id=org_b)
                for _ in range(15):
                    code, obj = request(route, token, body_a)
                    if code != 404:
                        break
                    time.sleep(1)
                require(code == 200 and isinstance(obj,str), 'P0_DOMAIN_RPC_ALLOWED_' + rpc)
                row = str(uuid.UUID(obj))
                require(sql('-Atqc', f"SELECT count(*) FROM public.{table} WHERE id='{row}' AND org_id='{org_a}'",capture=True).strip()=='1', 'P0_DOMAIN_RPC_ROW_SCOPE_' + rpc)
                require(request(route, other_token, body_a)[0] in (400,401,403), 'P0_DOMAIN_CROSS_TENANT_ACCEPTED_' + rpc)
                require(request(route, token, body_b)[0] in (400,401,403), 'P0_DOMAIN_CROSS_TENANT_ACCEPTED_' + rpc)
                require(request(route, body=body_a)[0] in (401,403,404), 'P0_DOMAIN_ANON_ACCEPTED_' + rpc)
                require(sql('-Atqc', f"SELECT count(*) FROM public.{table} WHERE org_id IN ('{org_a}','{org_b}')",capture=True).strip()=='1', 'P0_DOMAIN_DENIED_MUTATION_' + rpc)
                code, rows = request('/rest/v1/' + table + '?select=id&org_id=eq.' + org_a, other_token)
                require(code==200 and rows==[], 'P0_DOMAIN_RLS_CROSS_TENANT_' + rpc)
                print('DOMAIN_RPC_ALLOWED_DENIED_RLS_OK ' + rpc, flush=True)
            sql('-qc', f"UPDATE public.organization_members SET status='suspended' WHERE org_id='{org_a}' AND user_id='{user}';")
            for rpc, table, args in cases:
                require(request('/rest/v1/rpc/' + rpc, token, dict(args,p_org_id=org_a))[0] in (400,401,403), 'P0_DOMAIN_REVOKED_ACCEPTED_' + rpc)
                require(sql('-Atqc', f"SELECT count(*) FROM public.{table} WHERE org_id='{org_a}'",capture=True).strip()=='1', 'P0_DOMAIN_REVOKED_MUTATION_' + rpc)
                print('DOMAIN_RPC_COMMITTED_REVOCATION_DENIAL_OK ' + rpc, flush=True)
            print('DOMAIN_FIRST_SLICE_ONLY; 3 RPCs checked, concurrency and complete inventory remain open', flush=True)
            import runpy
            suite = runpy.run_path(str(root / 'tests/security/atlas-777-full-rpc-suite.py'))
            domain_failure = None
            try:
                suite['run_full_rpc_suite'](sql, request, require, token, other_token, user, other_user, org_a, org_b, pg, work)
            except RuntimeError as exc:
                if not str(exc).startswith('P0_FULL_RPC_'):
                    raise
                domain_failure = exc
                print('DOMAIN_P0_RETAINED: ' + str(exc), flush=True)
            # The dashboard uses separate disposable fixtures. Even a classified
            # domain assertion failure must not suppress independent evidence;
            # never convert a failure into a pass.
            analytics = runpy.run_path(str(root / 'tests/security/atlas-777-analytics-native-suite.py'))
            analytics['run_analytics_suite'](sql, request, require, token, other_token, user, other_user, pg, work, root)
            if domain_failure is not None:
                raise domain_failure
        finally:
            pending_error = sys.exc_info()[0] is not None
            try:
                cli('stop', '--project-id', project, '--no-backup')
            except Exception:
                print('P0_NATIVE_STACK_CLEANUP_FAILED', file=sys.stderr)
                if not pending_error:
                    raise RuntimeError('P0_NATIVE_STACK_CLEANUP_FAILED') from None


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Never print credentials, JWT, local status JSON or auth responses.
        marker = str(exc) if isinstance(exc, RuntimeError) and str(exc).startswith('P0_') else type(exc).__name__
        print('P0_NATIVE_BOOTSTRAP_FAILED: ' + marker, file=sys.stderr)
        sys.exit(1)
