-- D020 candidate: transactional, idempotent, lab verification before production.
BEGIN;
                SET LOCAL lock_timeout='5s';
                SET LOCAL statement_timeout='20s';
                CREATE TEMP TABLE atlas_777_acl_before ON COMMIT DROP AS
                SELECT c.oid AS relation_id, x.grantor, x.grantee, x.privilege_type, x.is_grantable
                FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) x
                WHERE c.oid IN ('public.organizations'::regclass,'public.organization_modules'::regclass,
                'public.organization_members'::regclass,'public.identity_permissions'::regclass,
                'public.identity_role_permissions'::regclass,'public.organization_role_permissions'::regclass,
                'public.audit_logs'::regclass,'public.profiles'::regclass);
                REVOKE TRUNCATE ON TABLE public.organizations, public.organization_modules,
                public.organization_members, public.identity_permissions, public.identity_role_permissions,
                public.organization_role_permissions, public.audit_logs, public.profiles FROM PUBLIC, anon, authenticated;
                DO $acl$
                BEGIN
                  IF (SELECT count(DISTINCT relation_id) FROM atlas_777_acl_before) <> 8
                     OR EXISTS (SELECT 1 FROM pg_class WHERE oid IN (SELECT relation_id FROM atlas_777_acl_before) AND NOT relrowsecurity)
                  THEN RAISE EXCEPTION 'P0_CENTRAL_ACL_SCOPE_OR_RLS'; END IF;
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
                      SELECT * FROM atlas_777_acl_before WHERE privilege_type<>'TRUNCATE' OR grantee NOT IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
                    ), after_other AS (
                      SELECT * FROM after_acl WHERE privilege_type<>'TRUNCATE' OR grantee NOT IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
                    )
                    (SELECT * FROM before_other EXCEPT SELECT * FROM after_other)
                    UNION ALL
                    (SELECT * FROM after_other EXCEPT SELECT * FROM before_other)
                  ) THEN RAISE EXCEPTION 'P0_LAB_ACL_UNRELATED_PRIVILEGE_CHANGED'; END IF;
                END $acl$;
                COMMIT;
