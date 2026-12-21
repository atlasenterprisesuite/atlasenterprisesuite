import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const read = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const root = "docs/governance/";
const form = read(root + "ATLAS_MASTER_CLOSURE_777.md");
const protocol = read(root + "ATLAS_MASTER_AUTONOMOUS_EXECUTION_PROTOCOL.md");
const registry = read(root + "ATLAS_MASTER_EVIDENCE_REGISTRY.md");
const pr = read(".github/pull_request_template.md");

test("gate matrix has exactly fifteen ordered unique pending gates", () => {
  const rows = [...form.matchAll(/^\| (G\d{2}) \|.+\| PENDING \|$/gm)];
  assert.deepEqual(rows.map(row => row[1]), Array.from({ length: 15 }, (_, i) => "G" + String(i + 1).padStart(2, "0")));
});
test("canonical documents and PR template refer to the versioned closure record", () => {
  for (const doc of [protocol, registry, pr]) {
    assert.match(doc, /ATLAS_MASTER_CLOSURE_777\.md/);
    assert.match(doc, /1\.0\.0/);
  }
  assert.match(form, /Version: 1\.0\.0/);
});
test("the canonical form keeps review and production distinct", () => {
  assert.match(form, /REVIEW READY/);
  assert.match(form, /not a release authorization/);
  assert.match(form, /leave G12–G14 pending/);
  assert.match(form, /P0 failure or missing mandatory evidence blocks advancement/);
});
test("existing evidence provenance and revision fields are retained", () => {
  for (const field of ["source_ref", "environment", "expected_sha", "deployed_sha", "verified_at", "atlas_master_evidence_registry"]) {
    assert.ok(form.includes(field), field);
  }
  assert.match(form, /synthetic merge-ref checks/);
  assert.match(form, /new candidate SHA invalidates/);
});
test("no new infrastructure or production authorization is implied", () => {
  assert.match(form, /does not introduce a control plane, workflow, executor, database, or permission/);
  assert.match(form, /No added spend or production mutation is authorized/);
  assert.match(form, /does not schedule, dispatch, retry or mutate jobs/);
});
test("relative document links resolve", () => {
  for (const [base, doc] of [[root + "ATLAS_MASTER_CLOSURE_777.md", form], [".github/pull_request_template.md", pr]]) {
    for (const match of doc.matchAll(/\]\(([^)]+\.md)\)/g)) {
      assert.ok(existsSync(new URL(match[1], new URL("../../" + base, import.meta.url))), match[1]);
    }
  }
});
