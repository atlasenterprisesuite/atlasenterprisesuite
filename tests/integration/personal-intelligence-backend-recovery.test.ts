import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const script = readFileSync(
  'tools/personal-intelligence/diagnose-canonical-backend.ps1',
  'utf8'
);

describe('ATLAS Personal Intelligence backend recovery PowerShell contract', () => {
  it('pins the canonical Supabase project and fails closed when it is not visible', () => {
    expect(script).toContain("ggmanzcgtlrvqfoccgsh");
    expect(script).toContain("CANONICAL_SUPABASE_PROJECT_NOT_VISIBLE");
    expect(script).toContain("DO_NOT_REPOINT_ATLAS_TO_ALTERNATE_PROJECT");
    expect(script).toContain("P0_BLOCKED");
    expect(script).toContain("exit 20");
  });

  it('uses only diagnostic Supabase commands', () => {
    expect(script).toContain("@('projects', 'list')");
    expect(script).toContain("@('--version')");
    expect(script).not.toMatch(/supabase\s+link/i);
    expect(script).not.toMatch(/db\s+push/i);
    expect(script).not.toMatch(/migration\s+(up|repair|new)/i);
    expect(script).not.toMatch(/functions\s+deploy/i);
  });

  it('does not request or print secret-class credentials', () => {
    expect(script).not.toMatch(/service[_-]?role/i);
    expect(script).not.toMatch(/access[_-]?token/i);
    expect(script).not.toMatch(/password/i);
    expect(script).not.toMatch(/OPENAI_API_KEY/);
  });

  it('captures repository SHA and checks the canonical public-health endpoint', () => {
    expect(script).toContain("@('rev-parse', 'HEAD')");
    expect(script).toContain('atlas-public-health');
    expect(script).toContain('READY_FOR_READ_ONLY_CANONICAL_AUDIT');
  });
});
