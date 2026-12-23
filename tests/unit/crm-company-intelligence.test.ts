import { test } from 'vitest';
import assert from 'node:assert/strict';
import { simulateCompanyIntelligence } from '../../packages/core/src/crm-company-intelligence';

test('complete corporate response is explicitly simulated and costs zero', () => {
  const result = simulateCompanyIntelligence('complete');
  assert(result.status === 'match');
  assert.equal(result.source, 'synthetic-fixture');
  assert.equal(result.live, false);
  assert.equal(result.creditsConsumed, 0);
  assert.deepEqual(result.company, {
    domain: 'northstar.example.test', displayName: 'Northstar Example Ltd.',
    industry: 'Manufacturing', employeeCount: 120
  });
});

test('partial data is not fabricated', () => {
  const result = simulateCompanyIntelligence('partial');
  assert.equal(result.status, 'match');
  assert.equal(result.company.industry, null);
  assert.equal(result.company.employeeCount, null);
});

test('empty and unavailable responses have distinct states', () => {
  assert.equal(simulateCompanyIntelligence('empty').status, 'empty');
  assert.equal(simulateCompanyIntelligence('unavailable').status, 'unavailable');
});

test('malformed fixture response fails closed and exposes no data', () => {
  const result = simulateCompanyIntelligence('malformed');
  assert.equal(result.status, 'invalid-response');
  assert.equal('company' in result, false);
});

test('only fixed fixture selectors are accepted; no real company or personal identifiers', () => {
  for (const input of [undefined, null, 1, {}, 'unknown', 'constructor', 'toString', 'example.com', 'person@example.test']) {
    const result = simulateCompanyIntelligence(input);
    assert.equal(result.status, 'blocked');
    assert.equal('company' in result, false);
    assert.equal(result.creditsConsumed, 0);
  }
});

test('repeat calls are deterministic and return isolated copies', () => {
  const first = simulateCompanyIntelligence('complete');
  assert(first.status === 'match');
  first.company.displayName = 'changed';
  const second = simulateCompanyIntelligence('complete');
  assert(second.status === 'match');
  assert.equal(second.company.displayName, 'Northstar Example Ltd.');
});

test('all fixture outcomes remain offline and uncharged', () => {
  for (const scenario of ['complete','partial','empty','unavailable','malformed','unknown']) {
    const result = simulateCompanyIntelligence(scenario);
    assert.equal(result.live, false);
    assert.equal(result.source, 'synthetic-fixture');
    assert.equal(result.creditsConsumed, 0);
  }
});
