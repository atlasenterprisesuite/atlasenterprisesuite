import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TASK_ROUTING,
  MEGAORCHESTRATOR_TASK_TYPES,
  resolveTaskRoute,
} from '../../supabase/functions/atlas-copilot/task-routing.mjs';

type Descriptor = {
  id: string;
  configured: boolean;
  verified: boolean;
  capabilities: string[];
  profiles: string[];
};

const descriptor = (id: string, overrides: Partial<Descriptor> = {}): Descriptor => ({
  id,
  configured: true,
  verified: true,
  capabilities: ['generation', 'reasoning'],
  profiles: ['fast', 'balanced', 'deep'],
  ...overrides,
});

const allReady = [
  'atlas-local',
  'openai',
  'bedrock',
  'gemini',
  'anthropic',
  'grok',
  'deepseek',
  'mistral',
  'qwen',
  'codex-sovereign',
].map((id) => descriptor(id));

const zeroCostPolicy = {
  allowed_providers: [] as string[],
  zero_cost_providers: ['atlas-local'],
  enforce_zero_cost: true,
  allow_paid_single: false,
  allow_council: false,
};

// Benchmark routing is evaluated with paid providers allowed: the cost policy is
// the enforcement point (the gateway denies paid calls), not the router, so the
// router orders by benchmark preference and annotates the cost split.
const paidAllowedPolicy = {
  allowed_providers: [] as string[],
  zero_cost_providers: ['atlas-local'],
  enforce_zero_cost: false,
  allow_paid_single: true,
  allow_council: true,
};

describe('Megaorchestrator task routing defaults', () => {
  it('covers the seven benchmark tasks from the design', () => {
    expect([...MEGAORCHESTRATOR_TASK_TYPES].sort()).toEqual(
      ['computer_use', 'finance', 'from_scratch_code', 'health', 'legal', 'long_code', 'orchestration'].sort(),
    );
    for (const task of MEGAORCHESTRATOR_TASK_TYPES) {
      expect(DEFAULT_TASK_ROUTING[task]).toBeDefined();
      expect(DEFAULT_TASK_ROUTING[task].primary).toBeDefined();
      expect(DEFAULT_TASK_ROUTING[task].secondary).toBeDefined();
    }
  });

  it('never routes to Muse Wonder: the slot is recorded as unavailable, not promised', () => {
    for (const task of MEGAORCHESTRATOR_TASK_TYPES) {
      const entry = DEFAULT_TASK_ROUTING[task];
      expect(entry.primary).not.toMatch(/muse|wonder/i);
      expect(entry.secondary).not.toMatch(/muse|wonder/i);
    }
    const route = resolveTaskRoute({ task: 'orchestration', providers: allReady, costPolicy: paidAllowedPolicy });
    expect(route.unavailable).toContain('muse-wonder-full');
    expect(route.provider).toBe('anthropic');
  });

  it('maps Claude Opus tasks to the Anthropic adapter and GPT-6 tasks to OpenAI', () => {
    expect(resolveTaskRoute({ task: 'from_scratch_code', providers: allReady, costPolicy: paidAllowedPolicy }).provider).toBe('anthropic');
    expect(resolveTaskRoute({ task: 'health', providers: allReady, costPolicy: paidAllowedPolicy }).provider).toBe('anthropic');
    const finance = resolveTaskRoute({ task: 'finance', providers: allReady, costPolicy: paidAllowedPolicy });
    expect(finance.provider).toBe('anthropic');
    expect(finance.providers).toContain('openai');
  });

  it('uses council mode for orchestration and single mode for the other tasks', () => {
    expect(resolveTaskRoute({ task: 'orchestration', providers: allReady, costPolicy: paidAllowedPolicy }).mode).toBe('council');
    expect(resolveTaskRoute({ task: 'finance', providers: allReady, costPolicy: paidAllowedPolicy }).mode).toBe('single');
    expect(resolveTaskRoute({ task: 'legal', providers: allReady, costPolicy: paidAllowedPolicy }).mode).toBe('single');
  });

  it('falls back to the secondary when the primary is not verified', () => {
    const providers = allReady.map((p) => (p.id === 'anthropic' ? descriptor('anthropic', { verified: false }) : p));
    const route = resolveTaskRoute({ task: 'finance', providers, costPolicy: paidAllowedPolicy });
    expect(route.provider).toBe('openai');
    expect(route.fallback_used).toBe(true);
    expect(route.reason).toMatch(/secondary/);
  });

  it('orders remaining candidates cheapest-first (zero-cost before paid)', () => {
    const route = resolveTaskRoute({ task: 'legal', providers: allReady, costPolicy: paidAllowedPolicy });
    expect(route.providers[0]).toBe('anthropic');
    expect(route.providers[1]).toBe('openai');
    expect(route.providers.slice(2)).toContain('atlas-local');
    expect(route.providers.indexOf('atlas-local')).toBeLessThan(route.providers.indexOf('gemini'));
  });

  it('annotates the cost split instead of silently dropping paid candidates (the gateway cost policy enforces)', () => {
    const providers = [
      descriptor('atlas-local'),
      descriptor('openai'),
      descriptor('anthropic'),
    ];
    const route = resolveTaskRoute({ task: 'finance', providers, costPolicy: zeroCostPolicy });
    expect(route.providers).toEqual(['anthropic', 'openai', 'atlas-local']);
    expect(route.cost_tiers.zero_cost).toEqual(['atlas-local']);
    expect(route.cost_tiers.paid).toEqual(['anthropic', 'openai']);
  });

  it('fails closed when no provider can resolve the task', () => {
    expect(() =>
      resolveTaskRoute({ task: 'finance', providers: [descriptor('openai', { configured: false })], costPolicy: zeroCostPolicy }),
    ).toThrowError(/capability_unavailable/);
  });

  it('rejects an unknown task instead of guessing a route', () => {
    expect(() => resolveTaskRoute({ task: 'teleport', providers: allReady, costPolicy: zeroCostPolicy })).toThrowError(
      /invalid_input/,
    );
  });

  it('applies a valid organization override and ignores an invalid one', () => {
    const overridden = resolveTaskRoute({
      task: 'finance',
      providers: allReady,
      costPolicy: paidAllowedPolicy,
      overrides: { finance: { primary: 'gemini', secondary: 'openai', mode: 'council' } },
    });
    expect(overridden.provider).toBe('gemini');
    expect(overridden.mode).toBe('council');
    expect(overridden.override_applied).toBe(true);

    const ignored = resolveTaskRoute({
      task: 'finance',
      providers: allReady,
      costPolicy: paidAllowedPolicy,
      overrides: { finance: { primary: 'muse-wonder', secondary: 'openai', mode: 'single' } },
    });
    expect(ignored.provider).toBe('anthropic');
    expect(ignored.override_applied).toBe(false);
    expect(ignored.override_ignored_reason).toMatch(/muse-wonder/);
  });
});
