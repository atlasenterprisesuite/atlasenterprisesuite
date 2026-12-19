import { authorizedAtlasFetch, getActiveAtlasOrganization, getAtlasRealtimeConnection } from '../lib/atlasSession';
import { resolveAssistantModule } from './routeContext';

export type AssistantMode = 'auto' | 'atlas-local' | 'openai' | 'bedrock' | 'gemini' | 'anthropic' | 'grok' | 'deepseek' | 'mistral' | 'qwen' | 'codex-sovereign' | 'council';
export type AssistantProfile = 'fast' | 'balanced' | 'deep';
export type AssistantExecutionMode = 'auto' | 'interactive' | 'background';
export type AssistantResponsePreferences = {
  language: 'auto' | 'en' | 'es';
  tone: 'neutral' | 'professional' | 'friendly';
  detail: 'balanced' | 'concise' | 'detailed';
};

export type AssistantProviderState =
  | 'verified_for_request'
  | 'configured_unverified'
  | 'not_configured'
  | 'unavailable';

export type AssistantProviderReadiness = {
  id: string;
  state: 'verified' | 'configured-unverified' | 'configuration-required' | 'rate-limited' | 'unavailable';
  configured: boolean;
  verified: boolean;
  model: string | null;
  capabilities: string[];
  profiles: string[];
  error: string | null;
  api?: string | null;
  backend?: string | null;
  endpoint?: string | null;
  region?: string | null;
  feature_support?: Record<string, boolean>;
};

export type AssistantStatusResponse = {
  ok: boolean;
  authenticated: boolean;
  provider: string;
  provider_state: AssistantProviderState;
  model: string | null;
  storage_state: string;
  organization: string;
  role: string | null;
  capabilities: string[];
  providers?: AssistantProviderReadiness[];
  modes?: AssistantMode[];
  profiles?: AssistantProfile[];
  api?: string;
  local_runtime?: {
    state: string;
    last_error_code?: string | null;
    last_verified_at?: string | null;
    host_required?: boolean;
  };
  diarization?: {
    state: 'verified' | 'configured-unverified' | 'configuration-required' | 'unavailable' | string;
    configured: boolean;
    verified: boolean;
    provider: string;
    model?: string | null;
    endpoint?: string | null;
    error?: string | null;
  };
  cost_policy?: {
    dialogue_enabled?: boolean;
    enforce_zero_cost?: boolean;
    automatic_paid_calls?: boolean;
    automatic_api_cost_usd?: number | null;
    zero_cost_ready?: boolean;
    allow_paid_single?: boolean;
    allow_council?: boolean;
    allowed_providers?: string[];
    zero_cost_providers?: string[];
    emergency_openai_fallback?: {
      enabled?: boolean;
      configured?: boolean;
      ready?: boolean;
      daily_budget_usd?: number;
      reserve_usd?: number;
      max_output_tokens?: number;
    };
  };
};

export type AssistantUsageSummary = {
  ok: boolean;
  scope: 'organization' | 'actor';
  days: number;
  period_start: string;
  period_end: string;
  total_requests: number;
  completed_requests: number;
  failed_requests: number;
  average_latency_ms: number | null;
  automatic_api_cost_usd: number;
  tokens: { input: number; output: number; total: number };
  providers: Array<{ provider: string; requests: number; completed: number; failed: number; average_latency_ms: number | null; automatic_api_cost_usd: number }>;
  models: Array<{ model: string; requests: number }>;
};

export type AssistantConversation = {
  id: string;
  title: string | null;
  module: string;
  updated_at: string;
};

export type AssistantStoredMessage = {
  id: string;
  role: 'user' | 'assistant' | string;
  dialogue_turn?: number | null;
  trace_id?: string;
  content: {
    text?: string;
    dialogue?: {turn: number; provider: string; listener: string; model?: string | null};
    routing?: {
      mode?: string;
      providers?: string[];
      profile?: string;
    };
  } | string;
};

export type AssistantChatResponse = {
  ok: boolean;
  text: string;
  output?: string;
  conversation_id?: string | null;
  trace_id?: string | null;
  provider_state?: AssistantProviderState;
  provider?: string;
  providers?: string[];
  model?: string | null;
  mode?: AssistantMode;
  profile?: AssistantProfile;
  fallback_used?: boolean;
  strategy?: 'editorial' | 'parallel' | string | null;
  contributions?: Array<{ provider: string; model: string | null; role?: 'draft' | 'review' | 'contributor' | string | null; text?: string; turn?: number; listener?: string }>;
  background?: boolean;
  status?: string;
  persisted?: boolean;
  error?: string | null;
};

export type AssistantDiarizationSegment = {
  speaker_id: string;
  text: string;
  confidence?: number | null;
  start_ms?: number | null;
  end_ms?: number | null;
};

export type AssistantDiarizationResponse = {
  ok: boolean;
  provider: string;
  model?: string | null;
  segments: AssistantDiarizationSegment[];
};

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < buffer.length; index += chunkSize) {
    binary += String.fromCharCode(...buffer.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function parseCopilotResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || 'invalid_response' };
  }
  if (!response.ok || data?.ok === false) {
    throw new Error(String(data?.error || data?.message || `assistant_request_failed_${response.status}`));
  }
  return data as T;
}

async function assistantOrganization() {
  return getActiveAtlasOrganization();
}

async function assistantHeaders() {
  const organization = await assistantOrganization();
  return { organization, headers: { 'x-atlas-org-id': organization.id } };
}

export function hasVerifiedAssistantProvider(status: AssistantStatusResponse): boolean {
  if (Array.isArray(status.providers)) {
    return status.providers.some((provider) => provider.verified === true && provider.state === 'verified');
  }
  return status.provider_state === 'verified_for_request';
}

export function assistantProviderSummary(status: AssistantStatusResponse): string {
  const verified = status.providers?.filter((provider) => provider.verified).map((provider) => provider.id) || [];
  if (verified.length) return verified.join(', ');
  if (status.provider_state === 'verified_for_request') return status.provider || 'verified provider';
  return 'no verified provider';
}

export async function getAssistantStatus(): Promise<AssistantStatusResponse> {
  const { headers } = await assistantHeaders();
  const response = await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=status', {
    method: 'GET',
    headers
  });
  return parseCopilotResponse<AssistantStatusResponse>(response);
}

export async function getAssistantUsage(days = 30): Promise<AssistantUsageSummary> {
  const { headers } = await assistantHeaders();
  const safeDays = Math.min(90, Math.max(1, Math.trunc(days) || 30));
  const response = await authorizedAtlasFetch(`/functions/v1/atlas-copilot?api=usage&days=${safeDays}`, {
    method: 'GET',
    headers
  });
  return parseCopilotResponse<AssistantUsageSummary>(response);
}

export async function listAssistantConversations(): Promise<AssistantConversation[]> {
  const { headers } = await assistantHeaders();
  const response = await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=history', {
    method: 'GET',
    headers
  });
  const payload = await parseCopilotResponse<{ ok: boolean; conversations?: AssistantConversation[] }>(response);
  return Array.isArray(payload.conversations) ? payload.conversations : [];
}

export async function getAssistantConversation(id: string): Promise<{
  conversation: AssistantConversation;
  messages: AssistantStoredMessage[];
}> {
  const { headers } = await assistantHeaders();
  const response = await authorizedAtlasFetch(`/functions/v1/atlas-copilot?api=conversation&id=${encodeURIComponent(id)}`, {
    method: 'GET',
    headers
  });
  return parseCopilotResponse(response);
}

export async function diarizeAssistantAudio(input: {
  audio: Blob;
  sessionId: string;
  languageHints?: string[];
}): Promise<AssistantDiarizationResponse> {
  if (!input.audio.size) throw new Error('voice_no_speech');
  const { organization, headers } = await assistantHeaders();
  const audioBase64 = await blobToBase64(input.audio);
  const response = await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=diarize', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      organization_id: organization.id,
      audio_base64: audioBase64,
      mime_type: input.audio.type || 'audio/wav',
      session_id: input.sessionId,
      language_hints: input.languageHints || []
    })
  });
  return parseCopilotResponse<AssistantDiarizationResponse>(response);
}

export async function sendAssistantWorkspaceMessage(input: {
  message: string;
  conversationId?: string | null;
  mode: AssistantMode;
  profile: AssistantProfile;
  executionMode?: AssistantExecutionMode;
  responsePreferences?: AssistantResponsePreferences;
  dialogue?: {id: string; turns: 2 | 4};
  signal?: AbortSignal;
}): Promise<AssistantChatResponse> {
  const message = input.message.trim();
  if (!message) throw new Error('assistant_message_required');

  const { organization, headers } = await assistantHeaders();
  const response = await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=chat', {
    method: 'POST',
    headers,
    signal: input.signal,
    body: JSON.stringify({
      ...(input.dialogue ? {dialogue_turns: input.dialogue.turns, dialogue_id: input.dialogue.id} : {}),
      organization_id: organization.id,
      module: 'assistant',
      intent: input.profile,
      mode: input.mode,
      execution_mode: input.executionMode || 'auto',
      message,
      conversation_id: input.conversationId || null,
      capabilities_requested: ['generation', 'reasoning'],
      client_metadata: {
        modality: 'text',
        surface: 'atlas-assistant-workspace',
        response_preferences: input.responsePreferences
      }
    })
  });
  return parseCopilotResponse<AssistantChatResponse>(response);
}

export async function getAssistantBackgroundStatus(traceId: string): Promise<AssistantChatResponse> {
  const trace = traceId.trim();
  if (!trace) throw new Error('background_trace_required');
  const { headers } = await assistantHeaders();
  const response = await authorizedAtlasFetch(`/functions/v1/atlas-copilot?api=background&trace_id=${encodeURIComponent(trace)}`, {
    method: 'GET',
    headers
  });
  return parseCopilotResponse<AssistantChatResponse>(response);
}

export async function sendAssistantMessage(input: {
  message: string;
  pathname: string;
  conversationId?: string | null;
  modality: 'text' | 'voice';
}): Promise<AssistantChatResponse> {
  const message = input.message.trim();
  if (!message) throw new Error('assistant_message_required');

  const { organization, headers } = await assistantHeaders();
  const response = await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      organization_id: organization.id,
      module: resolveAssistantModule(input.pathname),
      intent: 'balanced',
      mode: 'auto',
      message,
      conversation_id: input.conversationId || null,
      capabilities_requested: ['generation'],
      client_metadata: {
        modality: input.modality,
        surface: 'atlas-assistant'
      }
    })
  });
  return parseCopilotResponse<AssistantChatResponse>(response);
}

export async function readAssistantDialogue(trace: string): Promise<{conversation_id: string; status: string; error_code?: string; messages: AssistantStoredMessage[]}> {
  const {headers}=await assistantHeaders();
  return parseCopilotResponse(await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=dialogue&trace_id='+encodeURIComponent(trace),{headers}));
}
export async function stopAssistantDialogue(trace: string): Promise<{cancelled: boolean}> {
  const {headers}=await assistantHeaders();
  return parseCopilotResponse(await authorizedAtlasFetch('/functions/v1/atlas-copilot?api=dialogue&trace_id='+encodeURIComponent(trace),{method:'POST',headers}));
}

// Supabase Postgres Changes is a wake-up signal only. Content is fetched again
// through the authenticated owner-scoped Edge endpoint, never trusted from socket frames.
export function watchAssistantDialogue(trace: string,onWake:()=>void,onState:(state:'connecting'|'subscribed'|'polling')=>void):()=>void {
  if(!/^[0-9a-f-]{36}$/i.test(trace))throw new Error('invalid_dialogue_id');
  const cfg=getAtlasRealtimeConnection();
  let socket: WebSocket | undefined, heartbeat: ReturnType<typeof setInterval> | undefined, closed=false;
  const topic='realtime:atlas-dialogue-'+trace;
  let ref=0;
  function send(topicName:string,event:string,payload:object){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({topic:topicName,event,payload,ref:String(++ref)}));}
  try {
    if(!cfg.accessToken)throw new Error('authentication_required');
    const url=new URL('/realtime/v1/websocket',cfg.url);if(url.protocol!=='https:')throw new Error('realtime_https_required');url.protocol='wss:';url.searchParams.set('apikey',cfg.publishableKey);url.searchParams.set('vsn','1.0.0');
    socket=new WebSocket(url);
    onState('connecting');
    socket.onopen=()=>{if(closed)return;send(topic,'phx_join',{config:{broadcast:{ack:false,self:false},presence:{enabled:false},postgres_changes:[{event:'INSERT',schema:'public',table:'atlas_ai_messages',filter:'trace_id=eq.'+trace}],private:false},access_token:cfg.accessToken});heartbeat=setInterval(()=>send('phoenix','heartbeat',{}),25000);};
    socket.onmessage=event=>{if(closed)return;try{const frame=JSON.parse(String(event.data));if(frame.topic!==topic)return;if(frame.event==='phx_reply'&&frame.ref==='1'){if(frame.payload?.status==='ok'&&Array.isArray(frame.payload?.response?.postgres_changes)&&frame.payload.response.postgres_changes.length){onState('subscribed');onWake();}else onState('polling');}else if(frame.event==='postgres_changes')onWake();else if(frame.event==='phx_error'||frame.event==='phx_close')onState('polling');}catch{/* untrusted frames are ignored */}};
    socket.onerror=socket.onclose=()=>{if(!closed)onState('polling');};
  }catch{onState('polling');}
  return ()=>{closed=true;if(heartbeat)clearInterval(heartbeat);if(socket){send(topic,'phx_leave',{});socket.close();}};
}
