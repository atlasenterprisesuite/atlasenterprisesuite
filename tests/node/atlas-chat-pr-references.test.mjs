import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAtlasPullRequests } from '../../apps/web/src/modules/knowledge/extractChatPullRequests.ts';

const url = n => 'https://github.com/atlasenterprisesuite/atlasenterprisesuite/pull/' + n;

test('extracts exact canonical links and explicitly scoped ATLAS PR references', () => {
  assert.deepEqual(extractAtlasPullRequests('See (' + url(374) + ') and ATLAS PR #1120.'), [
    { number: 374, href: url(374) }, { number: 1120, href: url(1120) }
  ]);
});
test('deduplicates numeric references in encounter order', () => {
  assert.deepEqual(extractAtlasPullRequests('ATLAS PR #1120; ' + url(374) + '\n' + url(1120)), [
    { number: 1120, href: url(1120) }, { number: 374, href: url(374) }
  ]);
});
test('ignores foreign URLs, generic issue numbers and malformed links', () => {
  assert.deepEqual(extractAtlasPullRequests([
    'PR #374', 'Issue #374', 'https://github.com/other/repo/pull/374',
    'https://github.com.atlas.example/atlasenterprisesuite/atlasenterprisesuite/pull/374',
    url(374) + '@example.org', url(374) + '/invalid', 'XATLAS PR #52',
    'ATLAS PR #0', 'ATLAS PR #01', 'ATLAS PR #999999999999999999999',
    'ATLAS PR #12abc'
  ].join('\n')), []);
});
test('does not accept objects or unbounded transcript inputs', () => {
  assert.deepEqual(extractAtlasPullRequests({ href: url(374) }), []);
  assert.deepEqual(extractAtlasPullRequests('x'.repeat(12001) + ' ' + url(374)), []);
});
test('bounds the results and re-derives them after redaction', () => {
  const refs = Array.from({ length: 35 }, (_, i) => 'ATLAS PR #' + (i + 1)).join(' ');
  assert.equal(extractAtlasPullRequests(refs).length, 20);
  assert.deepEqual(extractAtlasPullRequests('Reference removed by reviewer'), []);
});
