// Intelligence service for the ATLAS MCP hub (Addendum A.2 item 2 + A.3).
//
// The hub's atlas.intelligence.* tools reuse the atlas-copilot gateway modules
// in-process — the same implementation the Edge Function uses, not a parallel
// gateway. Adapters are built from process.env (same keys and model defaults as
// supabase/functions/atlas-copilot/index.ts); the store is in-memory and scoped to
// the orchestrator's single organization, and every call is audited through the
// runtime persistence (provider, model, cost, latency, fallback, task).
import { randomUUID } from 'node:crypto';
import { createProviderRegistry } from '../../../../supabase/functions/atlas-copilot/provider-registry.mjs';
import { createIntelligenceGateway, createIntelligenceRouter } from '../../../../supabase/functions/atlas-copilot/intelligence-gateway.mjs';
import { createCouncilOrchestrator } from '../../../../supabase/functions/atlas-copilot/council-orchestrator.mjs';
import { createToolGateway } from '../../../../supabase/functions/atlas-copilot/tool-gateway.mjs';
import { classifyTask } from '../../../../supabase/functions/atlas-copilot/task-classifier.mjs';
import { resolveTaskRoute } from '../../../../supabase/functions/atlas-copilot/task-routing.mjs';
import { synthesizeCouncil } from '../../../../supabase/functions/atlas-copilot/council-synthesizer.mjs';
import { DEFAULT_TASK_ROUTING, MEGAORCHESTRATOR_TASK_TYPES } from '../../../../supabase/functions/atlas-copilot/task-routing.mjs';
import { createOpenAIResponsesAdapter } from '../../../../supabase/functions/atlas-copilot/openai-responses-adapter.mjs';
import { createAtlasLocalResponsesAdapter } from '../../../../supabase/functions/atlas-copilot/atlas-local-responses-adapter.mjs';
import { createAmazonBedrockResponsesAdapter } from '../../../../supabase/functions/atlas-copilot/amazon-bedrock-responses-adapter.mjs';
import { createGeminiAdapter } from '../../../../supabase/functions/atlas-copilot/gemini-adapter.mjs';
import { createAnthropicAdapter } from '../../../../supabase/functions/atlas-copilot/anthropic-adapter.mjs';
import { createOpenAICompatibleChatAdapter } from '../../../../supabase/functions/atlas-copilot/openai-compatible-chat-adapter.mjs';
import { createCodexSovereignAdapter } from '../../../../supabase/functions/atlas-copilot/codex-sovereign-adapter.mjs';
import { DEFAULT_BASE_URLS, DEFAULT_BEDROCK_ENDPOINT, DEFAULT_BEDROCK_REGION, DEFAULT_MODELS, PROVIDER_IDS } from '../../../../supabase/functions/atlas-copilot/provider-defaults.mjs';
import type { AtlasMcpOperations } from '../../../../packages/atlas-mcp/src';
import type { AtlasActor } from '../../../../packages/governance/src';
import type { TenantScope } from '../../../../packages/core/src/index';
import type { AtlasRuntimePersistence } from '../../../../packages/ai-core/src';

const READINESS_CACHE_TTL_MS = 15_000;

type Env = Record<string, string | undefined>;

function clean(value: string | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function csvEnv(env: Env, name: string): string[] {
  return String(env[name] || '').split(',').map((v) => v.trim()).filter(Boolean);
}

function boolEnv(env: Env, name: string, fallback = false): boolean {
  const raw = clean(env[name]);
  if (raw === null) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function profileModels(env: Env, sharedName: string, fastName: string, balancedName: string, deepName: string, defaultModel: string | null) {
  const shared = clean(env[sharedName]) || clean(defaultModel);
  return {
    fast: clean(env[fastName]) || shared,
    balanced: clean(env[balancedName]) || shared,
    deep: clean(env[deepName]) || shared,
  };
}

export function costPolicyFromEnv(env: Env) {
  const zeroCost = csvEnv(env, 'ATLAS_AI_ZERO_COST_PROVIDERS').filter((id) => (PROVIDER_IDS as readonly string[]).includes(id));
  return {
    allowed_providers: csvEnv(env, 'ATLAS_AI_ALLOWED_PROVIDERS').filter((id) => (PROVIDER_IDS as readonly string[]).includes(id)),
    zero_cost_providers: zeroCost.length ? zeroCost : ['atlas-local'],
    enforce_zero_cost: boolEnv(env, 'ATLAS_AI_ENFORCE_ZERO_COST', true),
    allow_paid_single: boolEnv(env, 'ATLAS_AI_ALLOW_PAID_SINGLE', false),
    allow_council: boolEnv(env, 'ATLAS_AI_ALLOW_COUNCIL', false),
    // The orchestrator has no emergency-budget RPC; emergency fallback stays off.
    emergency_openai_enabled: false,
    emergency_openai_daily_budget_usd: 0,
    emergency_openai_reserve_usd: 0,
    emergency_openai_max_output_tokens: 512,
  };
}

// In-memory intelligence store, scoped to one organization. It satisfies the
// store interface the gateway needs and keeps a usage log for the providers tool.
class MemoryIntelligenceStore {
  private readonly conversations = new Map<string, Record<string, unknown>>();
  private readonly messages = new Map<string, Array<Record<string, unknown>>>();
  private readonly requests = new Map<string, Record<string, unknown>>();
  private conversationCount = 0;
  private requestCount = 0;
  private readonly organizationId: string;

  constructor(organizationId: string) {
    this.organizationId = organizationId;
  }

  private requireOrg(context: { organization_id?: string }) {
    if (!context || context.organization_id !== this.organizationId) {
      throw Object.assign(new Error('organization_mismatch'), { code: 'permission_denied', status: 403 });
    }
  }

  async createConversation({ context, module = 'atlas', title = null }: any) {
    this.requireOrg(context);
    const id = `conversation-${++this.conversationCount}`;
    const value = { id, module, title, org_id: context.organization_id };
    this.conversations.set(id, value);
    this.messages.set(id, []);
    return value;
  }

  async getConversation({ context, id }: any) {
    this.requireOrg(context);
    const value = this.conversations.get(id);
    if (!value) throw Object.assign(new Error('conversation_not_found'), { code: 'conversation_not_found', status: 404 });
    return value;
  }

  async appendMessage({ context, conversation_id, role, content, provenance = [], trace_id = null }: any) {
    this.requireOrg(context);
    await this.getConversation({ context, id: conversation_id });
    const item = { role, content, provenance, trace_id };
    this.messages.get(conversation_id)?.push(item);
    return item;
  }

  async listMessages({ context, conversation_id }: any) {
    this.requireOrg(context);
    await this.getConversation({ context, id: conversation_id });
    return [...(this.messages.get(conversation_id) ?? [])];
  }

  async startRequest({ context, trace_id, conversation_id, module, intent, capabilities_requested }: any) {
    this.requireOrg(context);
    const item: Record<string, unknown> = {
      id: `request-${++this.requestCount}`,
      trace_id,
      conversation_id,
      module,
      intent,
      capabilities_requested,
      status: 'started',
      created_at: new Date().toISOString(),
    };
    this.requests.set(item.id as string, item);
    return item;
  }

  async reserveEmergencyBudget() {
    return { allowed: false, reason: 'emergency_budget_not_configured' };
  }

  async completeRequest({ context, id, provider, model, capabilities_used, usage = {}, latency_ms }: any) {
    this.requireOrg(context);
    const item = this.requests.get(id);
    if (!item) throw Object.assign(new Error('request_not_found'), { code: 'request_not_found', status: 404 });
    Object.assign(item, { status: 'completed', provider, model, capabilities_used, usage, latency_ms, completed_at: new Date().toISOString() });
    return item;
  }

  async failRequest({ context, id, error_code, latency_ms }: any) {
    this.requireOrg(context);
    const item = this.requests.get(id);
    if (!item) throw Object.assign(new Error('request_not_found'), { code: 'request_not_found', status: 404 });
    Object.assign(item, { status: 'failed', error_code, latency_ms, completed_at: new Date().toISOString() });
    return item;
  }

  usageSummary() {
    const rows = [...this.requests.values()];
    const providers = new Map<string, { provider: string; requests: number; completed: number; failed: number; latency_total_ms: number; latency_count: number; automatic_api_cost_usd: number }>();
    let latencyTotal = 0;
    let latencyCount = 0;
    let costTotal = 0;
    for (const row of rows) {
      const provider = String(row.provider || 'unassigned');
      const entry = providers.get(provider) || { provider, requests: 0, completed: 0, failed: 0, latency_total_ms: 0, latency_count: 0, automatic_api_cost_usd: 0 };
      entry.requests += 1;
      if (row.status === 'completed') entry.completed += 1;
      if (row.status === 'failed') entry.failed += 1;
      const latency = Number(row.latency_ms);
      if (Number.isFinite(latency)) {
        entry.latency_total_ms += latency;
        entry.latency_count += 1;
        latencyTotal += latency;
        latencyCount += 1;
      }
      const cost = Number((row.usage as Record<string, unknown> | undefined)?.atlas_routing && ((row.usage as any).atlas_routing.automatic_api_cost_usd ?? 0)) || 0;
      entry.automatic_api_cost_usd += cost;
      costTotal += cost;
      providers.set(provider, entry);
    }
    return {
      total_requests: rows.length,
      completed_requests: rows.filter((r) => r.status === 'completed').length,
      failed_requests: rows.filter((r) => r.status === 'failed').length,
      average_latency_ms: latencyCount ? Math.round(latencyTotal / latencyCount) : null,
      automatic_api_cost_usd: Number(costTotal.toFixed(6)),
      providers: [...providers.values()].map((p) => ({
        ...p,
        average_latency_ms: p.latency_count ? Math.round(p.latency_total_ms / p.latency_count) : null,
        automatic_api_cost_usd: Number(p.automatic_api_cost_usd.toFixed(6)),
      })),
    };
  }
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} is required`);
  return value;
}

export interface IntelligenceServiceOptions {
  env?: Env;
  scope: TenantScope;
  fetchFn?: typeof fetch;
  persistence?: AtlasRuntimePersistence;
  audit?: (event: Record<string, unknown>) => void | Promise<void>;
  adapters?: Array<Record<string, unknown>>;
}

export function createIntelligenceService(options: IntelligenceServiceOptions) {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const scope = options.scope;
  const costPolicy = costPolicyFromEnv(env);
  const adapters = options.adapters ?? [
    createAtlasLocalResponsesAdapter({
      baseUrl: clean(env.ATLAS_LOCAL_AI_URL),
      token: env.ATLAS_LOCAL_AI_TOKEN || '',
      accessClientId: env.ATLAS_LOCAL_AI_ACCESS_CLIENT_ID || '',
      accessClientSecret: env.ATLAS_LOCAL_AI_ACCESS_CLIENT_SECRET || '',
      models: profileModels(env, 'ATLAS_LOCAL_AI_MODEL', 'ATLAS_LOCAL_AI_MODEL_FAST', 'ATLAS_LOCAL_AI_MODEL_BALANCED', 'ATLAS_LOCAL_AI_MODEL_DEEP', null),
      allowUnauthenticated: boolEnv(env, 'ATLAS_LOCAL_AI_ALLOW_UNAUTHENTICATED', false),
      allowInsecure: boolEnv(env, 'ATLAS_LOCAL_AI_ALLOW_INSECURE', false),
      fetchFn,
    }),
    createOpenAIResponsesAdapter({ apiKey: env.OPENAI_API_KEY || '', models: profileModels(env, 'ATLAS_OPENAI_MODEL', 'ATLAS_OPENAI_MODEL_FAST', 'ATLAS_OPENAI_MODEL_BALANCED', 'ATLAS_OPENAI_MODEL_DEEP', DEFAULT_MODELS.openai), fetchFn }),
    createAmazonBedrockResponsesAdapter({
      apiKey: env.AWS_BEARER_TOKEN_BEDROCK || env.ATLAS_BEDROCK_API_KEY || '',
      region: clean(env.ATLAS_BEDROCK_REGION) || DEFAULT_BEDROCK_REGION,
      endpoint: clean(env.ATLAS_BEDROCK_ENDPOINT) || DEFAULT_BEDROCK_ENDPOINT,
      baseUrl: clean(env.ATLAS_BEDROCK_BASE_URL),
      models: profileModels(env, 'ATLAS_BEDROCK_MODEL', 'ATLAS_BEDROCK_MODEL_FAST', 'ATLAS_BEDROCK_MODEL_BALANCED', 'ATLAS_BEDROCK_MODEL_DEEP', clean(env.ATLAS_BEDROCK_ENDPOINT) === 'mantle' ? DEFAULT_MODELS.bedrock_mantle : DEFAULT_MODELS.bedrock_runtime),
      runtimeVerified: boolEnv(env, 'ATLAS_BEDROCK_RUNTIME_VERIFIED', false),
      fetchFn,
    }),
    createGeminiAdapter({ apiKey: env.GEMINI_API_KEY || env.GOOGLE_AI_API_KEY || '', models: profileModels(env, 'ATLAS_GEMINI_MODEL', 'ATLAS_GEMINI_MODEL_FAST', 'ATLAS_GEMINI_MODEL_BALANCED', 'ATLAS_GEMINI_MODEL_DEEP', DEFAULT_MODELS.gemini), fetchFn }),
    createAnthropicAdapter({ apiKey: env.ANTHROPIC_API_KEY || '', models: profileModels(env, 'ATLAS_ANTHROPIC_MODEL', 'ATLAS_ANTHROPIC_MODEL_FAST', 'ATLAS_ANTHROPIC_MODEL_BALANCED', 'ATLAS_ANTHROPIC_MODEL_DEEP', DEFAULT_MODELS.anthropic), fetchFn }),
    createOpenAICompatibleChatAdapter({ id: 'grok', apiKey: env.XAI_API_KEY || env.GROK_API_KEY || '', baseUrl: clean(env.ATLAS_GROK_BASE_URL) || DEFAULT_BASE_URLS.grok, models: profileModels(env, 'ATLAS_GROK_MODEL', 'ATLAS_GROK_MODEL_FAST', 'ATLAS_GROK_MODEL_BALANCED', 'ATLAS_GROK_MODEL_DEEP', DEFAULT_MODELS.grok), backend: 'xai', fetchFn }),
    createOpenAICompatibleChatAdapter({ id: 'deepseek', apiKey: env.DEEPSEEK_API_KEY || '', baseUrl: clean(env.ATLAS_DEEPSEEK_BASE_URL) || DEFAULT_BASE_URLS.deepseek, models: { fast: clean(env.ATLAS_DEEPSEEK_MODEL_FAST) || clean(env.ATLAS_DEEPSEEK_MODEL) || DEFAULT_MODELS.deepseek_fast, balanced: clean(env.ATLAS_DEEPSEEK_MODEL_BALANCED) || clean(env.ATLAS_DEEPSEEK_MODEL) || DEFAULT_MODELS.deepseek, deep: clean(env.ATLAS_DEEPSEEK_MODEL_DEEP) || clean(env.ATLAS_DEEPSEEK_MODEL) || DEFAULT_MODELS.deepseek }, backend: 'deepseek', fetchFn }),
    createOpenAICompatibleChatAdapter({ id: 'mistral', apiKey: env.MISTRAL_API_KEY || '', baseUrl: clean(env.ATLAS_MISTRAL_BASE_URL) || DEFAULT_BASE_URLS.mistral, models: profileModels(env, 'ATLAS_MISTRAL_MODEL', 'ATLAS_MISTRAL_MODEL_FAST', 'ATLAS_MISTRAL_MODEL_BALANCED', 'ATLAS_MISTRAL_MODEL_DEEP', DEFAULT_MODELS.mistral), backend: 'mistral', fetchFn }),
    createOpenAICompatibleChatAdapter({ id: 'qwen', apiKey: env.QWEN_API_KEY || env.DASHSCOPE_API_KEY || '', baseUrl: clean(env.ATLAS_QWEN_BASE_URL) || DEFAULT_BASE_URLS.qwen, models: profileModels(env, 'ATLAS_QWEN_MODEL', 'ATLAS_QWEN_MODEL_FAST', 'ATLAS_QWEN_MODEL_BALANCED', 'ATLAS_QWEN_MODEL_DEEP', DEFAULT_MODELS.qwen), backend: 'alibaba-model-studio', fetchFn }),
    createCodexSovereignAdapter({ endpoint: clean(env.ATLAS_CODEX_SOVEREIGN_URL), token: env.ATLAS_CODEX_SOVEREIGN_TOKEN || '', model: clean(env.ATLAS_CODEX_SOVEREIGN_MODEL), fetchFn }),
  ];
  const registry = createProviderRegistry({ providers: adapters as never });
  const store = new MemoryIntelligenceStore(scope.organizationId);
  let readinessCache: { checkedAt: number; providers: unknown[] } | null = null;

  async function readiness(profile = 'balanced', fresh = false) {
    if (!fresh && readinessCache && Date.now() - readinessCache.checkedAt < READINESS_CACHE_TTL_MS) return readinessCache.providers;
    const providers = await registry.readiness({ profile });
    readinessCache = { checkedAt: Date.now(), providers };
    return providers;
  }

  async function auditEvent(event: Record<string, unknown>) {
    if (options.audit) await options.audit(event);
    if (options.persistence) {
      await options.persistence.appendEvent({
        eventId: randomUUID(),
        taskId: String(event.correlationId || event.trace_id || randomUUID()),
        scope,
        type: String(event.type),
        actorId: String(event.actorId || ''),
        agentId: String(event.actorId || ''),
        providerId: (event.providerId as string | null) ?? null,
        outcome: event.outcome as 'success' | 'denied' | 'failed',
        correlationId: String(event.correlationId || event.trace_id || ''),
        payload: (event.payload as Record<string, unknown>) || {},
        createdAt: new Date().toISOString(),
      } as never);
    }
  }

  function principalFor(actor: AtlasActor) {
    return {
      organization_id: scope.organizationId,
      user_id: actor.actorId,
      roles: [] as string[],
      permissions: ['intelligence.use'],
      session_id: `mcp-${randomUUID()}`,
      request_id: randomUUID(),
    };
  }

  async function run(mode: 'auto' | 'council', args: Record<string, unknown>, actor: AtlasActor) {
    const message = requiredString(args, 'message');
    const intent = typeof args.intent === 'string' && ['fast', 'balanced', 'deep'].includes(args.intent) ? args.intent : 'balanced';
    const providers = await readiness(intent, true);
    const router = createIntelligenceRouter({
      providers: providers as never,
      allowedProviders: costPolicy.allowed_providers,
      preferredProviders: costPolicy.zero_cost_providers,
      taskRouting: { resolveTaskRoute },
      costPolicy,
    });
    const council = createCouncilOrchestrator({ registry: registry as never, synthesizer: synthesizeCouncil });
    const gateway = createIntelligenceGateway({
      router,
      registry: registry as never,
      council,
      store: store as never,
      costPolicy,
      toolGateway: createToolGateway(),
      classifier: classifyTask,
    });
    const request: Record<string, unknown> = {
      module: typeof args.module === 'string' && args.module.trim() ? args.module : 'atlas',
      intent,
      mode,
      message,
      capabilities_requested: Array.isArray(args.capabilities_requested) ? args.capabilities_requested : ['generation'],
    };
    if (typeof args.task === 'string' && (MEGAORCHESTRATOR_TASK_TYPES as readonly string[]).includes(args.task)) request.task = args.task;
    const principal = principalFor(actor);
    try {
      const result = await gateway.execute({ context: principal, request });
      await auditEvent({
        type: mode === 'council' ? 'atlas.intelligence.council' : 'atlas.intelligence.ask',
        actorId: actor.actorId,
        providerId: result.provider,
        outcome: 'success',
        correlationId: result.trace_id,
        trace_id: result.trace_id,
        payload: {
          provider: result.provider,
          providers: result.providers,
          model: result.model,
          mode: result.mode,
          task: result.task,
          fallback_used: result.fallback_used,
          latency_ms: result.latency,
          automatic_api_cost_usd: result.automatic_api_cost_usd,
        },
      });
      return {
        ok: true,
        output: result.output,
        provider: result.provider,
        providers: result.providers,
        model: result.model,
        mode: result.mode,
        task: result.task,
        classification: result.classification,
        fallback_used: result.fallback_used,
        synthesis: result.synthesis,
        contributions: result.contributions,
        latency_ms: result.latency,
        automatic_api_cost_usd: result.automatic_api_cost_usd,
        trace_id: result.trace_id,
        conversation_id: result.conversation_id,
      };
    } catch (error) {
      const code = (error as { code?: string })?.code || 'internal_error';
      await auditEvent({
        type: mode === 'council' ? 'atlas.intelligence.council' : 'atlas.intelligence.ask',
        actorId: actor.actorId,
        providerId: null,
        outcome: 'failed',
        correlationId: (error as { trace_id?: string })?.trace_id || principal.request_id,
        trace_id: (error as { trace_id?: string })?.trace_id || principal.request_id,
        payload: { error_code: code, mode, task: request.task || null },
      });
      throw error;
    }
  }

  async function providersOperation(args: Record<string, unknown>, actor: AtlasActor) {
    const profile = typeof args.profile === 'string' && ['fast', 'balanced', 'deep'].includes(args.profile) ? args.profile : 'balanced';
    const providers = await readiness(profile, true);
    const result = {
      ok: true,
      organization_id: scope.organizationId,
      providers,
      cost_policy: {
        enforce_zero_cost: costPolicy.enforce_zero_cost,
        zero_cost_providers: costPolicy.zero_cost_providers,
        allow_paid_single: costPolicy.allow_paid_single,
        allow_council: costPolicy.allow_council,
        allowed_providers: costPolicy.allowed_providers,
      },
      task_routing: DEFAULT_TASK_ROUTING,
      unavailable_slots: ['muse-wonder-full', 'muse-wonder'],
      usage: store.usageSummary(),
    };
    await auditEvent({
      type: 'atlas.intelligence.providers',
      actorId: actor.actorId,
      providerId: null,
      outcome: 'success',
      correlationId: randomUUID(),
      payload: { providers: (providers as unknown[]).length, profile },
    });
    return result;
  }

  const operations: AtlasMcpOperations = {
    intelligenceAsk: (args, actor) => run('auto', args, actor),
    intelligenceCouncil: (args, actor) => run('council', args, actor),
    intelligenceProviders: (args, actor) => providersOperation(args, actor),
  };

  return { operations, costPolicy, readiness, store, registry };
}
