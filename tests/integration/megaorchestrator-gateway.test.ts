import { describe, expect, it } from 'vitest';
import { createIntelligenceGateway, createIntelligenceRouter } from '../../supabase/functions/atlas-copilot/intelligence-gateway.mjs';
import { createProviderRegistry } from '../../supabase/functions/atlas-copilot/provider-registry.mjs';
import { createCouncilOrchestrator } from '../../supabase/functions/atlas-copilot/council-orchestrator.mjs';
import { createToolGateway } from '../../supabase/functions/atlas-copilot/tool-gateway.mjs';
import { classifyTask } from '../../supabase/functions/atlas-copilot/task-classifier.mjs';
import { resolveTaskRoute } from '../../supabase/functions/atlas-copilot/task-routing.mjs';
import { synthesizeCouncil } from '../../supabase/functions/atlas-copilot/council-synthesizer.mjs';

type FakeAdapterOptions = { failCode?: string; text?: string };

function fakeAdapter(id: string, options: FakeAdapterOptions = {}) {
  return {
    descriptor: () => ({ id, configured: true, verified: false, capabilities: ['generation', 'reasoning'], profiles: ['fast', 'balanced', 'deep'], model: `${id}-model` }),
    probe: async () => ({ configured: true, verified: true, provider: id, model: `${id}-model`, error: null }),
    execute: async () => {
      if (options.failCode) throw Object.assign(new Error(options.failCode), { code: options.failCode, status: options.failCode === 'provider_rate_limited' ? 429 : 502 });
      return { provider: id, model: `${id}-model`, text: options.text ?? `${id} reply`, capabilities_used: ['generation'], usage: {}, provenance: [], tool_calls: [] };
    },
  };
}

function fakeStore() {
  const conversations = new Map<string, any>();
  const messages = new Map<string, any[]>();
  const requests = new Map<string, any>();
  let conversationCount = 0;
  let requestCount = 0;
  return {
    createConversation: async ({ module, title }: any) => {
      const id = `conversation-${++conversationCount}`;
      const value = { id, module, title };
      conversations.set(id, value);
      messages.set(id, []);
      return value;
    },
    getConversation: async ({ id }: any) => {
      const value = conversations.get(id);
      if (!value) throw Object.assign(new Error('conversation_not_found'), { code: 'conversation_not_found', status: 404 });
      return value;
    },
    appendMessage: async ({ conversation_id, role, content, provenance = [], trace_id }: any) => {
      const item = { role, content, provenance, trace_id };
      messages.get(conversation_id)?.push(item);
      return item;
    },
    listMessages: async ({ conversation_id }: any) => messages.get(conversation_id) ?? [],
    startRequest: async (value: any) => {
      const item = { id: `request-${++requestCount}`, ...value };
      requests.set(item.id, item);
      return item;
    },
    reserveEmergencyBudget: async () => ({ allowed: false, reason: 'emergency_budget_not_configured' }),
    completeRequest: async ({ id, ...patch }: any) => Object.assign(requests.get(id), patch),
    failRequest: async ({ id, ...patch }: any) => Object.assign(requests.get(id), patch),
    _requests: requests,
  };
}

const context = { organization_id: 'org-1', user_id: 'user-1', roles: ['member'], permissions: ['intelligence.use'], session_id: 's-1', request_id: 'r-1' };

function makeGateway(adapters: Array<ReturnType<typeof fakeAdapter>>, costPolicy: any, options: { taskRouting?: boolean } = {}) {
  const registry = createProviderRegistry({ providers: adapters });
  const descriptors = adapters.map((a: any) => ({ ...a.descriptor(), configured: true, verified: true }));
  const router = createIntelligenceRouter({
    providers: descriptors,
    allowedProviders: [],
    preferredProviders: costPolicy.zero_cost_providers || [],
    taskRouting: options.taskRouting === false ? null : { resolveTaskRoute },
    costPolicy,
  });
  const council = createCouncilOrchestrator({ registry, synthesizer: synthesizeCouncil });
  const store = fakeStore();
  const gateway = createIntelligenceGateway({
    router,
    registry,
    council,
    store,
    costPolicy,
    toolGateway: createToolGateway(),
    classifier: classifyTask,
  });
  return { gateway, store };
}

describe('Megaorchestrator gateway integration', () => {
  it('routes a finance question to the benchmark primary (anthropic) with task classification', async () => {
    const { gateway } = makeGateway(
      [fakeAdapter('anthropic', { text: 'Anthropic finance reply.' }), fakeAdapter('openai', { text: 'OpenAI reply.' }), fakeAdapter('atlas-local', { text: 'Local reply.' })],
      { allowed_providers: [], zero_cost_providers: ['atlas-local'], enforce_zero_cost: false, allow_paid_single: true, allow_council: false },
    );
    const result = await gateway.execute({
      context,
      request: { message: 'Resume el presupuesto del trimestre.', mode: 'auto' },
    });
    expect(result.provider).toBe('anthropic');
    expect(result.task).toBe('finance');
    expect(result.output).toContain('Anthropic finance reply');
  });

  it('runs council with two providers and returns a synthesized answer, never a claimed decision', async () => {
    const { gateway } = makeGateway(
      [fakeAdapter('openai', { text: 'El ingreso fue de 5000 dolares.' }), fakeAdapter('gemini', { text: 'El ingreso fue de 5000 dolares.' })],
      { allowed_providers: [], zero_cost_providers: ['atlas-local'], enforce_zero_cost: false, allow_paid_single: true, allow_council: true },
    );
    const result = await gateway.execute({
      context,
      request: { message: 'Compara los ingresos del trimestre.', mode: 'council' },
    });
    expect(result.mode).toBe('council');
    expect(result.providers).toHaveLength(2);
    expect(result.output).toContain('Acuerdos');
    expect(result.synthesis).toBeDefined();
    expect(result.synthesis.agreements.length).toBe(1);
    expect((result as Record<string, unknown>).decision).toBeUndefined();
  });

  it('replaces a failed council provider with the next compatible one', async () => {
    // Without task routing the council runs the first two providers in registry
    // order, so the failing member is inside the council and the fallback fires.
    const { gateway } = makeGateway(
      [
        fakeAdapter('openai', { text: 'OpenAI reply.' }),
        fakeAdapter('gemini', { failCode: 'provider_unavailable' }),
        fakeAdapter('anthropic', { text: 'Anthropic reply.' }),
      ],
      { allowed_providers: [], zero_cost_providers: ['atlas-local'], enforce_zero_cost: false, allow_paid_single: true, allow_council: true },
      { taskRouting: false },
    );
    const result = await gateway.execute({
      context,
      request: { message: 'Compara las opciones.', mode: 'council' },
    });
    expect(result.providers).toContain('anthropic');
    expect(result.fallback_used).toBe(true);
    expect(result.output).toContain('OpenAI reply');
  });

  it('falls through to the next provider when the auto primary fails', async () => {
    const { gateway } = makeGateway(
      [fakeAdapter('anthropic', { failCode: 'provider_rate_limited' }), fakeAdapter('openai', { text: 'OpenAI fallback reply.' })],
      { allowed_providers: [], zero_cost_providers: ['atlas-local'], enforce_zero_cost: false, allow_paid_single: true, allow_council: false },
    );
    const result = await gateway.execute({
      context,
      request: { message: 'Resume el presupuesto del trimestre.', mode: 'auto' },
    });
    expect(result.provider).toBe('openai');
    expect(result.fallback_used).toBe(true);
  });

  it('denies a paid council when no pre-authorization exists', async () => {
    const { gateway } = makeGateway(
      [fakeAdapter('openai', { text: 'A' }), fakeAdapter('gemini', { text: 'B' })],
      { allowed_providers: [], zero_cost_providers: ['atlas-local'], enforce_zero_cost: true, allow_paid_single: false, allow_council: false },
    );
    await expect(
      gateway.execute({ context, request: { message: 'Compara las opciones.', mode: 'council' } }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/cost|paid_provider/) });
  });

  it('escalates a write request to council instead of deciding alone', async () => {
    const { gateway } = makeGateway(
      [fakeAdapter('atlas-local', { text: 'Local reply.' }), fakeAdapter('codex-sovereign', { text: 'Codex reply.' })],
      { allowed_providers: [], zero_cost_providers: ['atlas-local', 'codex-sovereign'], enforce_zero_cost: true, allow_paid_single: false, allow_council: false },
    );
    const result = await gateway.execute({
      context,
      request: { message: 'Crea un nuevo módulo de nómina.', mode: 'auto' },
    });
    expect(result.mode).toBe('council');
    expect(result.task).toBe('from_scratch_code');
  });

  it('records provider, model, latency and cost in the request audit', async () => {
    const { gateway, store } = makeGateway(
      [fakeAdapter('anthropic', { text: 'Anthropic finance reply.' }), fakeAdapter('openai', { text: 'OpenAI reply.' })],
      { allowed_providers: [], zero_cost_providers: ['atlas-local'], enforce_zero_cost: false, allow_paid_single: true, allow_council: false },
    );
    const result = await gateway.execute({
      context,
      request: { message: 'Resume el presupuesto del trimestre.', mode: 'auto' },
    });
    const completed = [...store._requests.values()].find((r: any) => r.status === 'completed' || r.provider);
    expect(result.provider).toBe('anthropic');
    expect(result.latency).toBeGreaterThanOrEqual(0);
    expect(completed?.provider).toBe('anthropic');
    expect(completed?.usage?.atlas_routing).toBeDefined();
  });
});
