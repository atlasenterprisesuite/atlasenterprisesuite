import { describe, expect, it } from 'vitest';
import { AtlasOrchestrator, InMemoryPersistence } from '../../packages/ai-core/src';
import { ToolExecutor } from '../../packages/atlas-mcp/src';
import type { AtlasActor } from '../../packages/governance/src';
import { createIntelligenceService } from '../../apps/atlas-orchestrator/src/intelligence/service';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };

const analyst: AtlasActor = {
  actorId: 'atlas-gemini-analyst',
  kind: 'agent',
  scope,
  permissions: ['ai.task.read', 'ai.repo.read', 'ai.ci.read', 'ai.audit.read', 'ai.review.submit', 'ai.intelligence.use', 'ai.intelligence.providers'],
};

function fakeAdapter(id: string, options: { text?: string; failCode?: string } = {}) {
  return {
    descriptor: () => ({ id, configured: true, verified: false, capabilities: ['generation', 'reasoning'], profiles: ['fast', 'balanced', 'deep'], model: `${id}-model` }),
    probe: async () => ({ configured: true, verified: true, provider: id, model: `${id}-model`, error: null }),
    execute: async () => {
      if (options.failCode) throw Object.assign(new Error(options.failCode), { code: options.failCode, status: 502 });
      return { provider: id, model: `${id}-model`, text: options.text ?? `${id} reply`, capabilities_used: ['generation'], usage: {}, provenance: [], tool_calls: [] };
    },
  };
}

const paidEnv = {
  ATLAS_AI_ENFORCE_ZERO_COST: 'false',
  ATLAS_AI_ALLOW_PAID_SINGLE: 'true',
  ATLAS_AI_ALLOW_COUNCIL: 'true',
};

function buildService(adapters: Array<ReturnType<typeof fakeAdapter>>, env: Record<string, string> = paidEnv) {
  const persistence = new InMemoryPersistence();
  const service = createIntelligenceService({ env, scope, persistence, adapters: adapters as never });
  const orchestrator = new AtlasOrchestrator({ persistence });
  const executor = new ToolExecutor({ orchestrator, persistence, operations: service.operations });
  return { service, persistence, executor };
}

describe('Megaorchestrator MCP intelligence service', () => {
  it('answers ask through the hub with task routing and classification', async () => {
    const { executor } = buildService([
      fakeAdapter('anthropic', { text: 'Anthropic finance reply.' }),
      fakeAdapter('openai', { text: 'OpenAI reply.' }),
      fakeAdapter('atlas-local', { text: 'Local reply.' }),
    ]);
    const result = await executor.execute(
      'atlas.intelligence.ask',
      { message: 'Resume el presupuesto del trimestre.' },
      analyst,
    ) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.provider).toBe('anthropic');
    expect(result.task).toBe('finance');
    expect(result.output).toContain('Anthropic finance reply');
    expect(result.trace_id).toBeTruthy();
  });

  it('runs council through the hub and returns a synthesized answer', async () => {
    const { executor } = buildService([
      fakeAdapter('openai', { text: 'El ingreso fue de 5000 dolares.' }),
      fakeAdapter('gemini', { text: 'El ingreso fue de 5000 dolares.' }),
    ]);
    const result = await executor.execute(
      'atlas.intelligence.council',
      { message: 'Compara los ingresos del trimestre.' },
      analyst,
    ) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.mode).toBe('council');
    expect(String(result.output)).toContain('Acuerdos');
    expect(result.synthesis).toBeDefined();
    expect((result as Record<string, unknown>).decision).toBeUndefined();
  });

  it('lists provider readiness, cost policy and the task routing table', async () => {
    const { executor } = buildService([fakeAdapter('anthropic'), fakeAdapter('atlas-local')]);
    const result = await executor.execute('atlas.intelligence.providers', {}, analyst) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.organization_id).toBe('org-a');
    const providers = result.providers as Array<{ id: string; state: string }>;
    expect(providers.map((p) => p.id)).toContain('anthropic');
    expect(providers.find((p) => p.id === 'anthropic')?.state).toBe('verified');
    expect((result.cost_policy as Record<string, unknown>).allow_council).toBe(true);
    expect((result.task_routing as Record<string, unknown>).finance).toBeDefined();
    expect(result.unavailable_slots).toContain('muse-wonder-full');
    expect(result.usage).toBeDefined();
  });

  it('audits every intelligence call in the runtime persistence', async () => {
    const { executor, persistence } = buildService([
      fakeAdapter('anthropic', { text: 'Anthropic finance reply.' }),
    ]);
    const result = await executor.execute(
      'atlas.intelligence.ask',
      { message: 'Resume el presupuesto del trimestre.' },
      analyst,
    ) as Record<string, unknown>;
    const events = await persistence.listEvents(scope, String(result.trace_id));
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('atlas.intelligence.ask');
    expect(events[0].outcome).toBe('success');
    expect((events[0].payload as Record<string, unknown>).provider).toBe('anthropic');
    expect((events[0].payload as Record<string, unknown>).task).toBe('finance');
  });

  it('fails closed on a paid ask when the cost policy enforces zero-cost', async () => {
    const { executor } = buildService(
      [fakeAdapter('anthropic', { text: 'Anthropic reply.' })],
      { ATLAS_AI_ENFORCE_ZERO_COST: 'true', ATLAS_AI_ALLOW_PAID_SINGLE: 'false', ATLAS_AI_ALLOW_COUNCIL: 'false' },
    );
    await expect(
      executor.execute('atlas.intelligence.ask', { message: 'Resume el presupuesto.' }, analyst),
    ).rejects.toThrowError(/paid_provider_blocked_by_zero_cost_policy|provider_unavailable/);
  });

  it('rejects cross-organization access in the memory store', async () => {
    const { service } = buildService([fakeAdapter('atlas-local')]);
    await expect(
      (service.store as any).createConversation({
        context: { organization_id: 'org-other', user_id: 'user-1' },
        module: 'atlas',
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });
});
