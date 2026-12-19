-- D020 follow-up: only change defaults controllable by the Foundation owner.
-- Run on the disposable native database. Managed-provider creator remains separate.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='20s';
CREATE TEMP TABLE atlas_777_defaults_before ON COMMIT DROP AS
SELECT d.defaclrole AS owner_id,d.defaclnamespace AS schema_id,d.defaclobjtype AS object_type,
  x.grantor,x.grantee,x.privilege_type,x.is_grantable
FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE ON TABLES FROM PUBLIC, anon, authenticated;
DO $check$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) x
    WHERE d.defaclrole='postgres'::regrole AND d.defaclnamespace='public'::regnamespace
      AND d.defaclobjtype='r' AND x.privilege_type='TRUNCATE'
      AND x.grantee IN (0,'anon'::regrole::oid,'authenticated'::regrole::oid)
  ) THEN RAISE EXCEPTION 'P0_DEFAULT_ACL_CLIENT_TRUNCATE_REMAINS'; END IF;
  IF EXISTS (
    WITH after_acl AS (
      SELECT d.defaclrole AS owner_id,d.defaclnamespace AS schema_id,d.defaclobjtype AS object_type,
        x.grantor,x.grantee,x.privilege_type,x.is_grantable
      FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x
    ), before_other AS (
      SELECT * FROM atlas_777_defaults_before
      WHERE NOT (owner_id='postgres'::regrole AND schema_id='public'::regnamespace
        AND object_type='r' AND privilege_type='TRUNCATE'
        AND grantee IN (0,'anon'::regrole::oid,'authenticated'::regrole::oid))
    ), after_other AS (
      SELECT * FROM after_acl
      WHERE NOT (owner_id='postgres'::regrole AND schema_id='public'::regnamespace
        AND object_type='r' AND privilege_type='TRUNCATE'
        AND grantee IN (0,'anon'::regrole::oid,'authenticated'::regrole::oid))
    )
    (SELECT * FROM before_other EXCEPT SELECT * FROM after_other)
    UNION ALL
    (SELECT * FROM after_other EXCEPT SELECT * FROM before_other)
  ) THEN RAISE EXCEPTION 'P0_DEFAULT_ACL_UNRELATED_CHANGE'; END IF;
END $check$;
-- Created only in isolated native replay; verify effective, not just explicit ACL.
CREATE TABLE public.atlas_777_d020_default_acl_probe(id integer);
DO $check$
BEGIN
  IF has_table_privilege('anon','public.atlas_777_d020_default_acl_probe','TRUNCATE')
     OR has_table_privilege('authenticated','public.atlas_777_d020_default_acl_probe','TRUNCATE')
     OR NOT has_table_privilege('service_role','public.atlas_777_d020_default_acl_probe','TRUNCATE')
  THEN RAISE EXCEPTION 'P0_DEFAULT_ACL_PROBE_FAILED'; END IF;
END $check$;
DROP TABLE public.atlas_777_d020_default_acl_probe;
COMMIT;
