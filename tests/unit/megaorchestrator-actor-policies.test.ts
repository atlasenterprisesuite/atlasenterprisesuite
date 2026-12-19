import { describe, expect, it } from 'vitest';
import { actorPolicyAllows, DEFAULT_ACTOR_POLICIES } from '../../packages/atlas-mcp/src/actorPolicies';
import { visibleToolIds } from '../../packages/atlas-mcp/src/toolIds';
import type { AtlasActor } from '../../packages/governance/src';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };

const actor = (actorId: string, permissions: AtlasActor['permissions']): AtlasActor => ({
  actorId,
  kind: 'agent',
  scope,
  permissions,
});

const analyst = actor('atlas-gemini-analyst', ['ai.task.read', 'ai.repo.read', 'ai.ci.read', 'ai.audit.read', 'ai.review.submit', 'ai.intelligence.use', 'ai.intelligence.providers']);
const openaiReader = actor('atlas-openai-reader', ['ai.task.read', 'ai.repo.read', 'ai.ci.read', 'ai.audit.read', 'ai.review.submit', 'ai.intelligence.providers']);
const copilotEngineer = actor('atlas-copilot-engineer', ['ai.task.read', 'ai.task.update', 'ai.repo.read', 'ai.code.write', 'ai.test.execute', 'ai.pr.create', 'ai.intelligence.use', 'ai.intelligence.providers']);
const unknown = actor('some-other-agent', ['ai.task.read', 'ai.repo.read']);

describe('Megaorchestrator per-actor hub policies (deny-by-default)', () => {
  it('publishes a policy for every actor the hub can authenticate', () => {
    for (const actorId of ['atlas-gemini-analyst', 'atlas-openai-reader', 'atlas-copilot-reader', 'atlas-openai-engineer', 'atlas-copilot-engineer']) {
      expect(DEFAULT_ACTOR_POLICIES[actorId]).toBeDefined();
      expect(DEFAULT_ACTOR_POLICIES[actorId].tools.length).toBeGreaterThan(0);
    }
  });

  it('allows the analyst to call the intelligence tools', () => {
    expect(actorPolicyAllows(analyst, 'atlas.intelligence.ask')).toBe(true);
    expect(actorPolicyAllows(analyst, 'atlas.intelligence.council')).toBe(true);
    expect(actorPolicyAllows(analyst, 'atlas.intelligence.providers')).toBe(true);
  });

  it('denies intelligence ask/council to read-only actors, but allows the providers listing', () => {
    expect(actorPolicyAllows(openaiReader, 'atlas.intelligence.ask')).toBe(false);
    expect(actorPolicyAllows(openaiReader, 'atlas.intelligence.council')).toBe(false);
    expect(actorPolicyAllows(openaiReader, 'atlas.intelligence.providers')).toBe(true);
  });

  it('allows engineer actors to call the intelligence tools', () => {
    expect(actorPolicyAllows(copilotEngineer, 'atlas.intelligence.ask')).toBe(true);
    expect(actorPolicyAllows(copilotEngineer, 'atlas.intelligence.council')).toBe(true);
  });

  it('denies write tools to the analyst even when the permission set is broadened', () => {
    expect(actorPolicyAllows(analyst, 'atlas.code.propose')).toBe(false);
    expect(actorPolicyAllows(analyst, 'atlas.pr.create')).toBe(false);
  });

  it('falls back to the permission check for actors without a policy entry', () => {
    expect(actorPolicyAllows(unknown, 'atlas.task.read')).toBe(true);
  });

  it('hides policy-denied tools from tools/list', () => {
    expect(visibleToolIds(openaiReader)).not.toContain('atlas.intelligence.ask');
    expect(visibleToolIds(openaiReader)).toContain('atlas.intelligence.providers');
    expect(visibleToolIds(analyst)).toContain('atlas.intelligence.ask');
    expect(visibleToolIds(analyst)).toContain('atlas.intelligence.council');
  });
});
