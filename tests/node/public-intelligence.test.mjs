import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePublicRecord, comparePublicRecords, publicRecordDraft } from '../../apps/web/src/modules/knowledge/publicIntelligence.ts';

const date = '2026-12-19';
const record = (source, id) => preparePublicRecord(source, id, date);
test('four domains produce canonical public reference, never verified claims', () => {
  for (const [source,id,url] of [
    ['congress','119/hr/4405','https://www.congress.gov/bill/119th-congress/house-bill/4405'],
    ['federal-register','2026-12345','https://www.federalregister.gov/d/2026-12345'],
    ['fred','GDP','https://fred.stlouisfed.org/series/GDP'],
    ['archives','123456','https://catalog.archives.gov/id/123456']
  ]) {
    const r = record(source,id);
    assert.equal(r.url,url);
    assert.equal(r.status,'unverified');
    assert.equal(r.privacy,'metadata-only');
    assert.equal(r.observedOn,date);
  }
});
test('rejects unexpected sources, personal text, arbitrary links, malformed dates and identifiers', () => {
  for (const [source,id] of [['unknown','GDP'],['fred','https://example.net'],['archives','Jane Doe'],['congress','119/hr/4405?name=Jane'],['federal-register','2026-12345\n'],['fred','GDP/../secret']]) {
    assert.throws(() => record(source,id));
  }
  assert.throws(() => preparePublicRecord('fred','GDP','2026-02-30'));
});
test('draft contains reference metadata only and no claims, credentials or automatic approval', () => {
  const r = record('fred','GDP');
  const draft = publicRecordDraft({...r, status:'verified', victimName:'Private Name', sourceText:'sensitive'});
  assert.equal(draft.kind,'evidence');
  assert.equal(draft.sourceType,'document');
  assert.equal(draft.sourceRef,r.url);
  assert.equal(draft.sensitivity,'restricted');
  assert.match(draft.content,/unverified/);
  assert.doesNotMatch(JSON.stringify(draft),/Private Name|sensitive|verified":true/);
});
test('comparison is a reference alert, not proof a law or statistic changed', () => {
  const a = record('congress','119/hr/4405');
  const b = record('congress','119/hr/4406');
  assert.equal(comparePublicRecords(a,a).status,'same-reference');
  assert.equal(comparePublicRecords(a,b).status,'different-reference');
  assert.equal(comparePublicRecords(a,b).scenario,'Review official records before assessing impact.');
  assert.equal(comparePublicRecords(a,b).verified,false);
});
test('SHA-256 fingerprints reference metadata, not remote document contents', async () => {
  const { fingerprintPublicReference } = await import('../../apps/web/src/modules/knowledge/publicIntelligence.ts');
  const first = record('fred','GDP');
  const a = await fingerprintPublicReference(first);
  assert.match(a,/^[a-f0-9]{64}$/);
  assert.equal(a,await fingerprintPublicReference(first));
  assert.notEqual(a,await fingerprintPublicReference(record('fred','CPIAUCSL')));
});
