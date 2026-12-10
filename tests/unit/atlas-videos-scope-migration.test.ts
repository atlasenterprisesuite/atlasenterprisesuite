// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = 'supabase/migrations/20261208150000_atlas_api_keys_videos_scope.sql';
const ORIGINAL = 'supabase/migrations/20261128090000_atlas_api_keys.sql';

describe('atlas.videos.* API key scope migration', () => {
  it('extends the scopes CHECK constraint with videos.read', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('videos.read');
    expect(sql).toMatch(/atlas_api_keys_scopes_check/);
    expect(sql).toMatch(/'cloud.resources.read',\s*'cloud.observability.read',\s*'cloud.project.read',\s*'cloud.domain.verify',\s*'videos.read'/s);
  });

  it('documents why videos.read needs no extra identity permission', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('creator.read');
    expect(sql).toMatch(/every active organization member|active member/i);
  });

  it('does not touch the INSERT policy or the guard trigger', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    // No DDL against policies or the guard function (naming them in a comment
    // to explain why they need no change is documentation, not a change).
    expect(sql).not.toMatch(/create policy/i);
    expect(sql).not.toMatch(/drop policy/i);
    expect(sql).not.toMatch(/create or replace function/i);
    expect(sql).not.toMatch(/alter policy/i);
  });

  it('leaves the original API keys migration untouched', () => {
    const sql = readFileSync(ORIGINAL, 'utf8');
    expect(sql).not.toContain('videos.read');
  });
});
