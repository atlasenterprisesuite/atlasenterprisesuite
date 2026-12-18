import { describe, expect, it } from 'vitest';
import { createManifest, resolveCommitSha } from '../../scripts/write-deployment-manifest.mjs';

describe('ATLAS deployment manifest', () => {
  it('prefers GitHub SHA, then Cloudflare SHA, then local git SHA', () => {
    expect(resolveCommitSha({ GITHUB_SHA: 'github-sha', CF_PAGES_COMMIT_SHA: 'cf-sha' }, () => 'git-sha')).toBe('github-sha');
    expect(resolveCommitSha({ CF_PAGES_COMMIT_SHA: 'cf-sha' }, () => 'git-sha')).toBe('cf-sha');
    expect(resolveCommitSha({}, () => 'git-sha\n')).toBe('git-sha');
  });

  it('binds an explicit source SHA to checkout instead of the PR merge event SHA', () => {
    const source = 'a'.repeat(40);
    const merge = 'b'.repeat(40);
    expect(resolveCommitSha({ ATLAS_SOURCE_SHA: source, GITHUB_SHA: merge }, () => `${source}\n`)).toBe(source);
  });

  it('rejects a checkout that differs from the expected source', () => {
    expect(() => resolveCommitSha({ ATLAS_SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'a'.repeat(40) }, () => 'b'.repeat(40))).toThrow(/does not match/);
  });

  it('rejects malformed explicit source identities without consulting git', () => {
    let calls = 0;
    for (const source of ['', 'branch-name', 'a'.repeat(39), 'A'.repeat(40), 'a'.repeat(41)]) {
      expect(() => resolveCommitSha({ ATLAS_SOURCE_SHA: source, GITHUB_SHA: 'legacy' }, () => { calls++; return 'git'; })).toThrow(/source SHA is invalid/);
    }
    expect(calls).toBe(0);
  });

  it('fails closed when the explicit checkout cannot be inspected', () => {
    expect(() => resolveCommitSha({ ATLAS_SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'fallback' }, () => { throw new Error('private git diagnostic'); })).toThrow('ATLAS source checkout could not be verified');
  });

  it('creates a public attestation with no secret material', () => {
    expect(createManifest('abc123', '12345')).toEqual({
      service: 'atlas-enterprise-suite-web',
      commit_sha: 'abc123',
      source: 'github-main',
      target: 'cloudflare-workers-static-assets',
      run_id: '12345',
    });
  });
});
