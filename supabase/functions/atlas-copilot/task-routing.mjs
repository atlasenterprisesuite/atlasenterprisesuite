// Task routing for the ATLAS megaorchestrator (§3.1.1, §4, Addendum B.2.3).
// The benchmark table (§4) is a proposal in max configuration, not a confirmed rule:
// its primary (Muse Wonder Full) has no adapter and no verified API/credentials, so it
// is recorded as an unavailable slot and the router skips it by readiness instead of
// promising the integration. Claude Opus/Fable map to the Anthropic adapter and
// GPT-6 Astra to the OpenAI adapter. Defaults are configurable per organization via
// the `overrides` parameter of resolveTaskRoute (validated; invalid overrides are
// ignored fail-safe, never crash the call).
import { PROVIDER_IDS } from './provider-defaults.mjs';

export const MEGAORCHESTRATOR_TASK_TYPES = Object.freeze([
  'orchestration',
  'long_code',
  'finance',
  'from_scratch_code',
  'health',
  'computer_use',
  'legal',
]);

const ORDER = Object.freeze([...PROVIDER_IDS]);

function fail(code, status = 400, details = {}) {
  return Object.assign(new Error(code), { code, status, ...details });
}

function entry(task, primary, secondary, mode, benchmark_primary, benchmark_secondary, note) {
  return Object.freeze({ task, primary, secondary, mode, benchmark_primary, benchmark_secondary, note });
}

export const DEFAULT_TASK_ROUTING = Object.freeze({
  orchestration: entry(
    'orchestration', 'anthropic', 'openai', 'council', 'muse-wonder-full', 'claude-opus-5.5',
    'Benchmark primary Muse Wonder Full has no adapter; effective primary is Claude Opus 5.5 (anthropic), secondary GPT-6 Astra (openai).',
  ),
  long_code: entry(
    'long_code', 'anthropic', 'openai', 'single', 'muse-wonder-full', 'muse-wonder',
    'Benchmark primary/secondary are Muse Wonder (no adapter); effective routing is anthropic then openai.',
  ),
  finance: entry(
    'finance', 'anthropic', 'openai', 'single', 'muse-wonder-full', 'claude-fable-5.1',
    'Benchmark primary Muse Wonder Full has no adapter; effective primary is Claude (anthropic, Fable/Opus family), secondary GPT-6 Astra (openai).',
  ),
  from_scratch_code: entry(
    'from_scratch_code', 'anthropic', 'openai', 'single', 'claude-opus-5.5', 'gpt-6-astra',
    'Benchmark primary Claude Opus 5.5 maps to the Anthropic adapter; secondary GPT-6 Astra to OpenAI.',
  ),
  health: entry(
    'health', 'anthropic', 'openai', 'single', 'claude-opus-5.5', 'gpt-6-astra',
    'Benchmark primary Claude Opus 5.5 maps to the Anthropic adapter; secondary GPT-6 Astra to OpenAI.',
  ),
  computer_use: entry(
    'computer_use', 'anthropic', 'openai', 'single', 'claude-opus-5.5', 'claude-fable-5.1',
    'Benchmark secondary Claude Fable shares the Anthropic adapter, so it cannot be a distinct fallback provider; effective secondary is openai for real fallback diversity.',
  ),
  legal: entry(
    'legal', 'anthropic', 'openai', 'single', 'muse-wonder-full', 'muse-wonder',
    'Benchmark primary/secondary are Muse Wonder (no adapter); effective routing is anthropic then openai.',
  ),
});

// Slots the benchmark table names that cannot be routed to with the real registry.
export const TASK_ROUTING_UNAVAILABLE = Object.freeze({
  'muse-wonder-full': 'muse_wonder_adapter_missing',
  'muse-wonder': 'muse_wonder_adapter_missing',
  'claude-fable-5.1': 'shares_anthropic_adapter',
});

function validOverride(task, override) {
  if (!override || typeof override !== 'object') return null;
  const primary = typeof override.primary === 'string' ? override.primary : null;
  const secondary = typeof override.secondary === 'string' ? override.secondary : null;
  const mode = override.mode === 'council' ? 'council' : override.mode === 'single' ? 'single' : null;
  if (!primary || !ORDER.includes(primary)) return { reason: `invalid primary provider: ${String(primary)}` };
  if (secondary !== null && !ORDER.includes(secondary)) return { reason: `invalid secondary provider: ${String(secondary)}` };
  if (!mode) return { reason: `invalid mode: ${String(override.mode)}` };
  return { value: Object.freeze({ primary, secondary: secondary ?? primary, mode }) };
}

export function resolveTaskRoute({ task, providers = [], costPolicy = {}, overrides = {}, intent = 'balanced', capabilities_requested = ['generation'] } = {}) {
  if (typeof task !== 'string' || !MEGAORCHESTRATOR_TASK_TYPES.includes(task)) {
    throw fail('invalid_input', 400, { field: 'task', task: String(task) });
  }
  const defaults = DEFAULT_TASK_ROUTING[task];
  const rawOverride = overrides && typeof overrides === 'object' ? overrides[task] : null;
  let primary = defaults.primary;
  let secondary = defaults.secondary;
  let mode = defaults.mode;
  let override_applied = false;
  let override_ignored_reason = null;
  if (rawOverride) {
    const checked = validOverride(task, rawOverride);
    if (checked.value) {
      ({ primary, secondary, mode } = checked.value);
      override_applied = true;
    } else {
      override_ignored_reason = checked.reason;
    }
  }
  const allowed = new Set(Array.isArray(costPolicy.allowed_providers) ? costPolicy.allowed_providers : []);
  const zeroCost = new Set(Array.isArray(costPolicy.zero_cost_providers) ? costPolicy.zero_cost_providers : []);
  const capabilities = [...capabilities_requested];
  // Eligibility is readiness + allowlist only. Cost is NOT filtered here: the
  // gateway's cost policy is the single enforcement point, so a paid primary under
  // a zero-cost policy is denied there with an explicit cost code instead of
  // surfacing as a misleading "no provider available". The route annotates the
  // cost split so callers can see it.
  const eligible = (descriptor) => {
    if (!descriptor || !ORDER.includes(descriptor.id)) return false;
    if (descriptor.configured !== true || descriptor.verified !== true) return false;
    if (allowed.size && !allowed.has(descriptor.id)) return false;
    if (!capabilities.every((c) => (descriptor.capabilities || []).includes(c))) return false;
    if (intent && Array.isArray(descriptor.profiles) && descriptor.profiles.length && !descriptor.profiles.includes(intent)) return false;
    return true;
  };
  const byId = new Map(providers.filter(eligible).map((p) => [p.id, p]));
  const ordered = [];
  const push = (id) => {
    if (byId.has(id) && !ordered.includes(id)) ordered.push(id);
  };
  push(primary);
  push(secondary);
  // Switchyard rule (Addendum B): cheapest provider that resolves the task first.
  const rest = [...byId.keys()]
    .filter((id) => !ordered.includes(id))
    .sort((a, b) => {
      const aZero = zeroCost.has(a) ? 0 : 1;
      const bZero = zeroCost.has(b) ? 0 : 1;
      if (aZero !== bZero) return aZero - bZero;
      return ORDER.indexOf(a) - ORDER.indexOf(b);
    });
  ordered.push(...rest);
  if (!ordered.length) throw fail('capability_unavailable', 503, { task });
  const unavailable = [];
  for (const slot of [defaults.benchmark_primary, defaults.benchmark_secondary]) {
    if (slot && TASK_ROUTING_UNAVAILABLE[slot] && !unavailable.includes(slot)) unavailable.push(slot);
  }
  const provider = ordered[0];
  const fallback_used = provider !== primary;
  return Object.freeze({
    task,
    primary,
    secondary,
    mode,
    provider,
    providers: Object.freeze([...ordered]),
    cost_tiers: Object.freeze({
      zero_cost: Object.freeze(ordered.filter((id) => zeroCost.has(id))),
      paid: Object.freeze(ordered.filter((id) => !zeroCost.has(id))),
    }),
    unavailable: Object.freeze(unavailable),
    override_applied,
    override_ignored_reason,
    fallback_used,
    reason: fallback_used ? 'task_routing_primary_unavailable_secondary' : 'task_routing_primary_ready',
  });
}
