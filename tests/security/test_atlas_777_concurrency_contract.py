"""Offline contract tests only; no PostgreSQL or Auth runtime proof."""
import importlib.util
import os
import re
from pathlib import Path
import unittest
import uuid

path = Path(os.environ.get("ATLAS_SUITE_PATH", Path(__file__).with_name("atlas-777-full-rpc-suite.py")))
spec = importlib.util.spec_from_file_location("atlas_rpc_suite", path)
suite = importlib.util.module_from_spec(spec)
spec.loader.exec_module(suite)


class ConcurrencyContract(unittest.TestCase):
    def setUp(self):
        self.org = str(uuid.uuid4())
        self.row = str(uuid.uuid4())

    def test_worker_revalidation_after_business_lock(self):
        repair = Path(os.environ.get("ATLAS_REPAIR_PATH", Path(__file__).with_name("atlas-777-domain-scope-repair-candidate.sql"))).read_text()
        start = repair.index("create or replace function public.people_create_worker(")
        body = repair[start:repair.index("end $$;", start)]
        initial = body.index("if not public.has_identity_permission(p_org_id,'hr.write')")
        lock = body.index("lock table public.people_workers in row exclusive mode")
        membership = body.index("for share;", lock)
        recheck = body.index("not public.has_identity_permission(p_org_id,'hr.write')", membership)
        mutation = body.index("insert into public.people_workers", recheck)
        self.assertLess(initial, lock)
        self.assertLess(lock, membership)
        self.assertLess(membership, recheck)
        self.assertLess(recheck, mutation)
        self.assertIn("status='active'", body[lock:membership])
        self.assertIn("if not found or", body[membership:recheck])

    def test_worker_update_revalidation_after_row_lock(self):
        repair = Path(os.environ.get("ATLAS_REPAIR_PATH", Path(__file__).with_name("atlas-777-domain-scope-repair-candidate.sql"))).read_text()
        start = repair.index("create or replace function public.people_update_worker(")
        body = repair[start:repair.index("end $$;", start)]
        initial = body.index("if not public.has_identity_permission(p_org_id,'hr.write')")
        lock = body.index("for update;", initial)
        membership = body.index("for share;", lock)
        recheck = body.index("not public.has_identity_permission(p_org_id,'hr.write')", membership)
        mutation = body.index("update public.people_workers set", recheck)
        self.assertLess(initial, lock)
        self.assertLess(lock, membership)
        self.assertLess(membership, recheck)
        self.assertLess(recheck, mutation)
        self.assertIn("id=p_worker_id and org_id=p_org_id", body[initial:lock])
        self.assertIn("status='active'", body[lock:membership])

    def test_all_rpc_candidates_revalidate_after_the_target_lock(self):
        repair = Path(os.environ.get("ATLAS_REPAIR_PATH", Path(__file__).with_name("atlas-777-domain-scope-repair-candidate.sql"))).read_text()
        functions = dict(re.findall(r"create or replace function public\.(\w+)\s*(\([\s\S]*?\$\$;)", repair, re.I))
        self.assertEqual(set(functions), set(suite.SIGNATURES))
        for name, (table, key) in suite.CONCURRENT_LOCKS.items():
            with self.subTest(rpc=name):
                body = functions[name].lower()
                if key:
                    lock = re.search(r"for update(?: of r)?;", body)
                else:
                    mode = "access share" if name == "care_get_capability_readiness" else "row exclusive"
                    lock = re.search(r"lock table public\." + table + r" in " + mode + r" mode;", body)
                self.assertIsNotNone(lock, name)
                member = re.search(r"perform 1 from public\.organization_members\s+where org_id=p_org_id and user_id=auth\.uid\(\) and status='active'\s+for share;", body)
                self.assertIsNotNone(member, name)
                self.assertLess(lock.end(), member.start())
                check = body.index("public.has_identity_permission(p_org_id,", member.end())
                writes = list(re.finditer(r"\b(?:insert into|update) public\.\w+", body))
                # The membership lock must precede every business mutation.
                for write in writes:
                    self.assertLess(check, write.start())
                if not writes:
                    self.assertLess(check, body.index("return jsonb_build_object"))
                self.assertIn("if not found", body[member.end():check])
                self.assertNotIn("security invoker", body)
                self.assertIn("security definer", body)

    def test_authority_tables_are_serialized_before_final_check(self):
        repair = Path(os.environ.get("ATLAS_REPAIR_PATH", Path(__file__).with_name("atlas-777-domain-scope-repair-candidate.sql"))).read_text()
        functions = dict(re.findall(r"create or replace function public\.(\w+)\s*(\([\s\S]*?\$\$;)", repair, re.I))
        self.assertEqual(set(functions), set(suite.SIGNATURES))
        for name, body in functions.items():
            with self.subTest(rpc=name):
                authority = body.index("lock table public.identity_role_permissions, public.organization_role_permissions in share mode;")
                member = body.index("perform 1 from public.organization_members")
                self.assertLess(authority, member)
                self.assertLess(member, body.index("public.has_identity_permission(p_org_id,", member))

    def test_policy_inventory_matches_all_rpc_permission_checks(self):
        repair = Path(os.environ.get("ATLAS_REPAIR_PATH", Path(__file__).with_name("atlas-777-domain-scope-repair-candidate.sql"))).read_text()
        functions = dict(re.findall(r"create or replace function public\.(\w+)\s*(\([\s\S]*?\$\$;)", repair, re.I))
        self.assertEqual(set(suite.POLICY_PERMISSIONS), set(suite.SIGNATURES))
        for name, body in functions.items():
            with self.subTest(rpc=name):
                self.assertEqual(set(suite.POLICY_PERMISSIONS[name]),
                                 set(re.findall(r"has_identity_permission\(p_org_id,\s*'([^']+)'", body, re.I)))

    def test_policy_override_scope_and_validation(self):
        predicate, values = suite.policy_override_sql("payroll_transition_run", self.org, self.row, "owner")
        self.assertIn(self.org, predicate)
        self.assertIn("role='owner'", predicate)
        self.assertIn("'payroll.approve'", predicate)
        self.assertIn("'payroll.write'", predicate)
        self.assertEqual(values.count("false"), 2)
        self.assertIn(self.row, values)
        with self.assertRaises(ValueError):
            suite.policy_override_sql("payroll_transition_run", self.org, self.row, "owner'; DROP")
        with self.assertRaises(ValueError):
            suite.policy_override_sql("payroll_transition_run", "bad", self.row, "owner")

    def test_bootstrap_pins_all_acl_and_domain_candidates(self):
        import hashlib
        directory = Path(__file__).parent
        bootstrap = (directory / "atlas-777-native-bootstrap.py").read_text()
        for name in ("atlas-777-domain-scope-repair-candidate.sql",
                     "atlas-777-central-acl-repair-candidate.sql",
                     "atlas-777-default-acl-repair-candidate.sql"):
            raw = (directory / name).read_bytes()
            blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + bytes(1) + raw).hexdigest()
            self.assertIn(blob, bootstrap, name)

    def test_complete_inventory(self):
        self.assertEqual(set(suite.CONCURRENT_LOCKS), set(suite.SIGNATURES))
        self.assertEqual(len(suite.CONCURRENT_LOCKS), 22)

    def test_every_lock_is_specific_and_scoped(self):
        for name, (table, key) in suite.CONCURRENT_LOCKS.items():
            with self.subTest(rpc=name):
                args = {"p_org_id": self.org}
                if key:
                    args[key] = self.row
                sql = suite.concurrent_lock_sql(name, args)
                self.assertIn("public." + table, sql)
                if key:
                    self.assertIn("FOR UPDATE", sql)
                    self.assertIn(self.row, sql)
                    self.assertIn(self.org, sql)
                    self.assertIn("P0_CONCURRENT_LOCK_ROW_MISSING", sql)
                elif name == "care_get_capability_readiness":
                    self.assertIn("ACCESS EXCLUSIVE", sql)
                else:
                    self.assertIn("IN SHARE MODE", sql)

    def test_bad_uuid_rejected(self):
        with self.assertRaises(ValueError):
            suite.concurrent_lock_sql("people_update_worker", {"p_org_id": self.org, "p_worker_id": "invalid"})

    def test_missing_parameter_rejected(self):
        with self.assertRaises(KeyError):
            suite.concurrent_lock_sql("payroll_transition_run", {"p_org_id": self.org})

    def test_unknown_rpc_rejected(self):
        with self.assertRaises(KeyError):
            suite.concurrent_lock_sql("unknown", {})

    def test_valid_denial_keeps_state(self):
        self.assertTrue(suite.concurrent_denial_proven(400, {"message":"care_write_required"}, ("care_write_required",), "a", "a"))

    def test_success_never_counts(self):
        self.assertFalse(suite.concurrent_denial_proven(200, {"message":"care_write_required"}, ("care_write_required",), "a", "a"))

    def test_generic_denial_never_counts(self):
        self.assertFalse(suite.concurrent_denial_proven(403, {"message":"unrelated"}, ("care_write_required",), "a", "a"))

    def test_timeout_never_counts(self):
        self.assertFalse(suite.concurrent_denial_proven(504, {"message":"care_write_required"}, ("care_write_required",), "a", "a"))

    def test_mutation_never_counts(self):
        self.assertFalse(suite.concurrent_denial_proven(400, {"message":"care_write_required"}, ("care_write_required",), "a", "b"))

    def test_non_object_error_never_counts(self):
        self.assertFalse(suite.concurrent_denial_proven(403, None, ("care_write_required",), "a", "a"))

if __name__ == "__main__":
    unittest.main()
