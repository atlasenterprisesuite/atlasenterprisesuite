// Shared provider configuration for atlas-copilot.
// Single source of truth for provider ids and default model names, used by the
// Edge Function (Deno, index.ts) and by the MCP hub intelligence service (Node).
// Model names come from the existing repo configuration; no new model is invented
// here. Override with ATLAS_<PROVIDER>_MODEL[_FAST|_BALANCED|_DEEP] env vars.
export const PROVIDER_IDS = Object.freeze([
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
]);

export const DEFAULT_MODELS = Object.freeze({
  openai: 'gpt-6-astra',
  bedrock_runtime: 'us.openai.gpt-6-astra',
  bedrock_mantle: 'openai.gpt-6-astra',
  gemini: 'gemini-3.8-flash',
  anthropic: 'claude-sonnet-5-5',
  grok: 'grok-4.7',
  deepseek_fast: 'deepseek-flash',
  deepseek: 'deepseek-v4-pro',
  mistral: 'mistral-large-latest',
  qwen: 'qwen-plus',
});

export const DEFAULT_BASE_URLS = Object.freeze({
  grok: 'https://api.x.ai/v1',
  deepseek: 'https://api.deepseek.com',
  mistral: 'https://api.mistral.ai/v1',
  qwen: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
});

export const DEFAULT_BEDROCK_REGION = 'us-west-2';
export const DEFAULT_BEDROCK_ENDPOINT = 'runtime';
