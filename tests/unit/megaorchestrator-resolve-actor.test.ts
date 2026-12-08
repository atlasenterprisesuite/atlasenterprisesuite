import { describe, expect, it } from 'vitest';
import { resolveHttpActor } from '../../apps/atlas-orchestrator/src/runtime/auth';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };
const secrets = {
  ATLAS_MCP_GEMINI_TOKEN: 'gemini-token-0123456789abcdef',
  ATLAS_MCP_OPENAI_TOKEN: 'openai-token-0123456789abcdef',
  ATLAS_MCP_COPILOT_TOKEN: 'copilot-token-0123456789abcdef',
  ATLAS_MCP_OPENAI_WRITE_TOKEN: 'openai-write-token-0123456789',
  ATLAS_MCP_COPILOT_WRITE_TOKEN: 'copilot-write-token-0123456789',
};

describe('Megaorchestrator resolveHttpActor constant-time comparison', () => {
  it('resolves each known token to its actor', () => {
    expect(resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_GEMINI_TOKEN}`, scope, secrets).actorId).toBe('atlas-gemini-analyst');
    expect(resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_OPENAI_TOKEN}`, scope, secrets).actorId).toBe('atlas-openai-reader');
    expect(resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_COPILOT_TOKEN}`, scope, secrets).actorId).toBe('atlas-copilot-reader');
    expect(resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_OPENAI_WRITE_TOKEN}`, scope, secrets).actorId).toBe('atlas-openai-engineer');
    expect(resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_COPILOT_WRITE_TOKEN}`, scope, secrets).actorId).toBe('atlas-copilot-engineer');
  });

  it('rejects a wrong token of the same length', () => {
    expect(() => resolveHttpActor('Bearer gemini-token-0123456789abcdeg', scope, secrets)).toThrowError(/Unauthorized/);
  });

  it('rejects a wrong token of a different length without throwing a comparison error', () => {
    expect(() => resolveHttpActor('Bearer short', scope, secrets)).toThrowError(/Unauthorized/);
    expect(() => resolveHttpActor('Bearer a-very-much-longer-token-that-does-not-match-anything', scope, secrets)).toThrowError(
      /Unauthorized/,
    );
  });

  it('rejects missing and malformed authorization headers', () => {
    expect(() => resolveHttpActor(undefined, scope, secrets)).toThrowError(/Unauthorized/);
    expect(() => resolveHttpActor('Token abc', scope, secrets)).toThrowError(/Unauthorized/);
    expect(() => resolveHttpActor('Bearer ', scope, secrets)).toThrowError(/Unauthorized/);
  });

  it('rejects every token when no secrets are configured', () => {
    expect(() => resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_GEMINI_TOKEN}`, scope, {})).toThrowError(/Unauthorized/);
  });

  it('gives read-only actors the intelligence providers permission', () => {
    const actor = resolveHttpActor(`Bearer ${secrets.ATLAS_MCP_OPENAI_TOKEN}`, scope, secrets);
    expect(actor.permissions).toContain('ai.intelligence.providers');
    expect(actor.permissions).not.toContain('ai.intelligence.use');
  });
});
