import { getActiveAtlasOrganization, getAtlasAccessToken } from './atlasSession';
import type { ContentWorkspaceState } from '../../../../packages/creator/content_intelligence';
import type { WebLaunchBlueprint } from '../../../../packages/creator/web_launch';
import type { CreativePlan } from '../../../../packages/creator/creative_plan';
import { adaptNativeReadiness, type CreativeEngineReadiness } from '../../../../packages/creator/creative_engine';
import type { PromptExportPackage, PromptExportRequest } from '../../../../packages/creator/prompt_engine';
import type { ImageEditRequest } from '../../../../packages/creator/image_edit';
import type {
  CreatorAsset,
  CreatorReadinessResponse,
  ProductionSpec,
  ProductionSummary,
  ProviderId,
  ProviderReadiness
} from '../../../../packages/creator/types';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://ggmanzcgtlrvqfoccgsh.supabase.co';
const PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_wicVjdsduxa5FAnRW9k0Lw_HxtBW72d';

export type ContentWorkspaceRecord = ContentWorkspaceState & {
  organizationId: string;
  createdByUserId: string;
};

export type WebLaunchBlueprintRecord = WebLaunchBlueprint & {
  organizationId: string;
  createdByUserId: string;
};

function query(params: Record<string, string | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  return search.toString();
}

async function parseResponse(response: Response) {
  const data = await response.json().catch(() => ({ error: 'invalid_response' }));
  if (!response.ok) {
    const error = Object.assign(new Error(String(data?.error || `request_failed_${response.status}`)), {
      status: response.status,
      data
    });
    throw error;
  }
  return data;
}

async function requestWithToken(url: string, init: RequestInit, token: string) {
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  return fetch(url, {
    ...init,
    headers: {
      apikey: PUBLISHABLE_KEY,
      authorization: `Bearer ${token}`,
      ...(!isFormData ? { 'content-type': 'application/json' } : {}),
      ...(init.headers || {})
    }
  });
}

async function authenticatedResponse(url: string, init: RequestInit = {}) {
  let token = getAtlasAccessToken();
  if (!token) throw new Error('authentication_required');
  let response = await requestWithToken(url, init, token);
  if (response.status === 401) {
    await getActiveAtlasOrganization();
    token = getAtlasAccessToken();
    if (!token) throw new Error('session_expired');
    response = await requestWithToken(url, init, token);
  }
  return response;
}

async function authenticatedRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  return parseResponse(await authenticatedResponse(url, init)) as Promise<T>;
}

export async function creatorRequest<T>(
  api: string,
  params: Record<string, string | undefined> = {},
  init: RequestInit = {}
): Promise<T> {
  const suffix = query({ api, ...params });
  return authenticatedRequest<T>(`${SUPABASE_URL}/functions/v1/atlas-creator?${suffix}`, init);
}

export async function nativeCreatorRequest<T>(api: string, init: RequestInit = {}): Promise<T> {
  const suffix = query({ api });
  return authenticatedRequest<T>(`${SUPABASE_URL}/functions/v1/atlas-creator-native?${suffix}`, init);
}

function specFromWire(value: any): ProductionSpec {
  if (value?.production_spec_json && typeof value.production_spec_json === 'object') {
    const spec = value.production_spec_json as ProductionSpec;
    return {
      ...spec,
      id: String(value.id ?? spec.id),
      organizationId: String(value.organization_id ?? spec.organizationId),
      createdByUserId: String(value.created_by ?? spec.createdByUserId),
      version: Number(value.version ?? spec.version),
      createdAt: String(value.created_at ?? spec.createdAt),
      updatedAt: String(value.updated_at ?? spec.updatedAt)
    };
  }
  return value as ProductionSpec;
}

function summaryFromWire(value: any): ProductionSummary {
  return {
    id: String(value.id),
    title: String(value.title || ''),
    brief: String(value.brief || ''),
    status: value.status,
    durationSeconds: Number(value.duration_seconds ?? value.durationSeconds ?? 0),
    aspectRatio: value.aspect_ratio ?? value.aspectRatio ?? 'adaptive',
    resolutionPreference: value.resolution_preference ?? value.resolutionPreference ?? 'adaptive',
    audioEnabled: Boolean(value.audio_enabled ?? value.audioEnabled),
    version: Number(value.version || 1),
    createdAt: String(value.created_at ?? value.createdAt ?? ''),
    updatedAt: String(value.updated_at ?? value.updatedAt ?? '')
  } as ProductionSummary;
}

function assetFromWire(value: any): CreatorAsset {
  return {
    id: String(value.id),
    organizationId: String(value.organization_id ?? value.organizationId),
    productionId: String(value.production_id ?? value.productionId),
    generationJobId: value.generation_job_id ?? value.generationJobId ?? null,
    storagePath: String(value.storage_path ?? value.storagePath ?? ''),
    mediaType: value.media_type ?? value.mediaType,
    providerId: value.provider_id ?? value.providerId ?? null,
    providerAssetId: value.provider_asset_id ?? value.providerAssetId ?? null,
    mimeType: value.mime_type ?? value.mimeType ?? null,
    width: value.width ?? null,
    height: value.height ?? null,
    durationSeconds: value.duration_seconds ?? value.durationSeconds ?? null,
    provenance: value.provenance_json ?? value.provenance ?? {},
    createdAt: String(value.created_at ?? value.createdAt ?? ''),
    updatedAt: String(value.updated_at ?? value.updatedAt ?? '')
  } as CreatorAsset;
}


function webLaunchBlueprintFromWire(value: any): WebLaunchBlueprintRecord {
  const state = (value?.state_json ?? value?.stateJson ?? {}) as Partial<WebLaunchBlueprint>;
  return {
    ...(state as WebLaunchBlueprint),
    id: String(value?.id ?? state.id ?? ''),
    title: String(value?.title ?? state.title ?? 'Untitled web launch'),
    profile: state.profile ?? {
      brand: '',
      audience: '',
      competitors: [],
      promise: '',
      proof: '',
      primaryAction: '',
      tone: '',
      language: 'English'
    },
    masterPlan: state.masterPlan ?? null,
    hero: state.hero ?? null,
    motion: state.motion ?? null,
    copy: state.copy ?? null,
    construction: state.construction ?? null,
    conversionAudit: state.conversionAudit ?? null,
    launchPlan: state.launchPlan ?? null,
    version: Number(value?.version ?? state.version ?? 0),
    createdAt: String(value?.created_at ?? state.createdAt ?? ''),
    updatedAt: String(value?.updated_at ?? state.updatedAt ?? ''),
    organizationId: String(value?.organization_id ?? value?.organizationId ?? ''),
    createdByUserId: String(value?.created_by ?? value?.createdByUserId ?? '')
  };
}

function creativePlanFromWire(value: any): CreativePlan {
  const plan = (value?.plan_json ?? value) as CreativePlan;
  return {
    ...plan,
    id: String(value?.id ?? plan.id),
    organizationId: String(value?.organization_id ?? plan.organizationId ?? ''),
    createdByUserId: String(value?.created_by ?? plan.createdByUserId ?? ''),
    version: Number(value?.version ?? plan.version ?? 1),
    createdAt: String(value?.created_at ?? plan.createdAt ?? ''),
    updatedAt: String(value?.updated_at ?? plan.updatedAt ?? '')
  };
}

function contentWorkspaceFromWire(value: any): ContentWorkspaceRecord {
  const state = (value?.state_json ?? value?.stateJson ?? {}) as Partial<ContentWorkspaceState>;
  return {
    ...(state as ContentWorkspaceState),
    id: String(value?.id ?? state.id ?? ''),
    title: String(value?.title ?? state.title ?? 'Untitled content workspace'),
    profile: state.profile ?? { niche: '', objective: '', tone: '', platforms: [], audience: '', language: 'English' },
    audienceSeed: String(state.audienceSeed ?? ''),
    audience: state.audience ?? null,
    ideas: state.ideas ?? [],
    hooks: state.hooks ?? [],
    selectedIdeaId: state.selectedIdeaId ?? null,
    selectedHookId: state.selectedHookId ?? null,
    draft: state.draft ?? null,
    variants: state.variants ?? [],
    review: state.review ?? null,
    version: Number(value?.version ?? state.version ?? 0),
    createdAt: String(value?.created_at ?? state.createdAt ?? ''),
    updatedAt: String(value?.updated_at ?? state.updatedAt ?? ''),
    organizationId: String(value?.organization_id ?? value?.organizationId ?? ''),
    createdByUserId: String(value?.created_by ?? value?.createdByUserId ?? '')
  };
}

export const getCreatorReadiness = () => creatorRequest<CreatorReadinessResponse>('readiness');

export async function listCreatorProviders() {
  const data = await creatorRequest<{ ok: true; providers: ProviderReadiness[] }>('providers');
  return data.providers;
}

export async function listCreativeEngines(): Promise<CreativeEngineReadiness[]> {
  const data = await creatorRequest<{ ok: true; engines: CreativeEngineReadiness[] }>('engines');
  const engines = data.engines.slice();
  try {
    const native = await getNativeCreatorReadiness();
    engines.push(adaptNativeReadiness(native));
  } catch {
    // Native is optional. A failed probe is never converted into fake readiness.
  }
  return engines;
}

export async function exportCreatorPrompt(request: PromptExportRequest): Promise<PromptExportPackage> {
  const data = await creatorRequest<{ ok: true; prompt_package: PromptExportPackage }>('prompt-export', {}, {
    method: 'POST',
    body: JSON.stringify({
      media_kind: request.mediaKind,
      brief: request.brief,
      aspect_ratio: request.aspectRatio,
      destination: request.destination,
      language: request.language,
      negative_constraints: request.negativeConstraints,
      accessibility: request.accessibility
    })
  });
  return data.prompt_package;
}


export type GeneratedCreatorMusic = {
  blob: Blob;
  songId: string | null;
  provider: string | null;
  model: string | null;
};

export async function generateCreatorMusic(input: {
  prompt: string;
  durationSeconds?: number;
  instrumental?: boolean;
}): Promise<GeneratedCreatorMusic> {
  const suffix = query({ api: 'music-generate' });
  const response = await authenticatedResponse(`${SUPABASE_URL}/functions/v1/atlas-creator?${suffix}`, {
    method: 'POST',
    body: JSON.stringify({
      prompt: input.prompt,
      duration_seconds: input.durationSeconds ?? 60,
      instrumental: input.instrumental !== false
    })
  });
  if (!response.ok) {
    await parseResponse(response);
    throw new Error('music_generation_failed');
  }
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('audio/')) throw new Error('music_provider_invalid_response');
  const blob = await response.blob();
  if (!blob.size) throw new Error('music_provider_empty_audio');
  return {
    blob,
    songId: response.headers.get('x-atlas-song-id'),
    provider: response.headers.get('x-atlas-provider'),
    model: response.headers.get('x-atlas-model')
  };
}


export async function submitImageEdit(source: File, request: ImageEditRequest) {
  const form = new FormData();
  form.append('source', source);
  form.append('request', JSON.stringify(request));
  return creatorRequest<{ ok: true; asset: unknown; signed_url?: string }>('image-edit', {}, {
    method: 'POST',
    body: form
  });
}

export async function listCreatorProductions(signal?: AbortSignal) {
  const data = await creatorRequest<{ ok: true; productions: unknown[] }>('productions', {}, { signal });
  if (!data?.ok || !Array.isArray(data.productions)) throw new Error('invalid_productions');
  return data.productions.map(summaryFromWire);
}

export async function getCreatorProduction(id: string) {
  const data = await creatorRequest<{ ok: true; production: unknown }>('production', { id });
  return specFromWire(data.production);
}

export async function saveCreatorProduction(spec: ProductionSpec, expectedVersion: number) {
  const data = await creatorRequest<{ ok: true; production: unknown }>('save', {}, {
    method: 'POST', body: JSON.stringify({ spec, expected_version: expectedVersion })
  });
  return specFromWire(data.production);
}

export async function listContentWorkspaces() {
  const data = await creatorRequest<{ ok: true; workspaces: unknown[] }>('content-workspaces');
  return data.workspaces.map(contentWorkspaceFromWire);
}

export async function getContentWorkspace(id: string) {
  const data = await creatorRequest<{ ok: true; workspace: unknown }>('content-workspace', { id });
  return contentWorkspaceFromWire(data.workspace);
}

export async function saveContentWorkspace(workspace: ContentWorkspaceState, expectedVersion: number) {
  const data = await creatorRequest<{ ok: true; workspace: unknown }>('content-save', {}, {
    method: 'POST',
    body: JSON.stringify({ workspace, expected_version: expectedVersion })
  });
  return contentWorkspaceFromWire(data.workspace);
}



export async function listWebLaunchBlueprints() {
  const data = await creatorRequest<{ ok: true; blueprints: unknown[] }>('web-launch-blueprints');
  return data.blueprints.map(webLaunchBlueprintFromWire);
}

export async function getWebLaunchBlueprint(id: string) {
  const data = await creatorRequest<{ ok: true; blueprint: unknown }>('web-launch-blueprint', { id });
  return webLaunchBlueprintFromWire(data.blueprint);
}

export async function saveWebLaunchBlueprint(blueprint: WebLaunchBlueprint, expectedVersion: number) {
  const data = await creatorRequest<{ ok: true; blueprint: unknown }>('web-launch-save', {}, {
    method: 'POST',
    body: JSON.stringify({ blueprint, expected_version: expectedVersion })
  });
  return webLaunchBlueprintFromWire(data.blueprint);
}

export async function listCreativePlans() {
  const data = await creatorRequest<{ ok: true; creative_plans: unknown[] }>('creative-plans');
  return data.creative_plans.map(creativePlanFromWire);
}

export async function getCreativePlan(id: string) {
  const data = await creatorRequest<{ ok: true; creative_plan: unknown }>('creative-plan', { id });
  return creativePlanFromWire(data.creative_plan);
}

export async function saveCreativePlan(plan: CreativePlan, expectedVersion: number) {
  const data = await creatorRequest<{ ok: true; creative_plan: unknown }>('creative-plan-save', {}, {
    method: 'POST',
    body: JSON.stringify({ creative_plan: plan, expected_version: expectedVersion })
  });
  return creativePlanFromWire(data.creative_plan);
}

export async function listCreatorAssets(productionId?: string, signal?: AbortSignal) {
  const data = await creatorRequest<{ ok: true; assets: unknown[] }>('assets', {
    production_id: productionId
  }, { signal });
  if (!data?.ok || !Array.isArray(data.assets)) throw new Error('invalid_assets');
  return data.assets.map(assetFromWire);
}

export async function listCreatorRecordings() {
  const data = await creatorRequest<{ ok: true; recordings: CreatorRecording[] }>('recordings');
  return data.recordings;
}

export type CreatorAssetPreview = {
  ok: true;
  asset: CreatorAsset;
  signed_url: string;
  expires_in: number;
};

export async function getCreatorAssetPreview(assetId: string): Promise<CreatorAssetPreview> {
  const data = await creatorRequest<{ ok: true; asset: unknown; signed_url: string; expires_in: number }>(
    'asset-preview',
    { asset_id: assetId }
  );
  return {
    ...data,
    asset: assetFromWire(data.asset)
  };
}

export async function submitCreatorProduction(productionId: string, providerId: ProviderId) {
  return creatorRequest<{ ok: true; job: unknown }>('submit', {}, {
    method: 'POST', body: JSON.stringify({ production_id: productionId, provider_id: providerId })
  });
}

export async function getNativeCreatorReadiness() {
  return nativeCreatorRequest<{
    ok: true;
    renderer: 'atlas-native';
    billing_class: 'zero-cost';
    execution: 'self-hosted';
    native: { state: string; capabilities?: string[] };
  }>('readiness');
}

export async function submitNativeCreatorProduction(productionId: string, expectedVersion: number) {
  return nativeCreatorRequest<{ ok: true; job: unknown; asset: unknown; billing_class: 'zero-cost'; renderer: 'atlas-native' }>('generate', {
    method: 'POST',
    body: JSON.stringify({ production_id: productionId, expected_version: expectedVersion })
  });
}


export type CreatorRecordingReadiness = {
  ok: true;
  service: 'atlas-creator-recordings';
  organization_id: string;
  connected: boolean;
  reason: string | null;
  upload_allowed: boolean;
  bucket: 'atlas-creator-recordings' | null;
  checked_at: string;
};

export type CreatorRecording = {
  id: string;
  organization_id: string;
  created_by: string;
  language: 'es' | 'en';
  storage_bucket: 'atlas-creator-recordings';
  storage_path: string;
  mime_type: string;
  file_size_bytes: number;
  duration_seconds: number | null;
  source: 'teleprompter';
  created_at: string;
};

export const getCreatorRecordingReadiness = () =>
  creatorRequest<CreatorRecordingReadiness>('recording-readiness');

export async function uploadCreatorRecording(
  blob: Blob,
  language: 'es' | 'en',
  durationSeconds: number
) {
  const mimeType = String(blob.type || 'video/webm').split(';')[0] || 'video/webm';
  const extension = mimeType === 'video/mp4' ? 'mp4' : mimeType === 'video/quicktime' ? 'mov' : 'webm';
  const file = new File([blob], `atlas-teleprompter.${extension}`, { type: mimeType });
  const form = new FormData();
  form.append('recording', file);
  form.append('language', language);
  form.append('duration_seconds', String(Math.max(0, Math.round(durationSeconds))));
  const data = await creatorRequest<{ ok: true; recording: CreatorRecording }>(
    'recording-upload',
    {},
    { method: 'POST', body: form }
  );
  return data.recording;
}

export async function getCreatorRecordingDownload(recordingId: string) {
  return creatorRequest<{
    ok: true;
    recording: CreatorRecording;
    signed_url: string;
    expires_in: number;
  }>('recording-download', { recording_id: recordingId });
}

// Shared Suno reader. Credentials and account bindings remain on the Creator service.
export type CreatorSunoStatus = { configured: boolean; clip_ids: string[]; generation_available: false };
export type CreatorSunoMeter = { limits?: { per_day?: number; per_month?: number; per_lifetime?: number }; usage?: { daily?: number; monthly?: number; lifetime?: number } };
export type CreatorSunoUsage = { plan_id: string; features: string[]; metered_features: Record<string, CreatorSunoMeter>; total_usage?: CreatorSunoMeter };
export type CreatorSunoAudio = {
  id: string; status: 'submitted' | 'queued' | 'streaming' | 'complete' | 'error';
  title: string | null; created_at: string; song_url: string | null;
};
export type CreatorSunoAlignment = {
  audio_id: string; status: 'processing' | 'complete' | 'unavailable';
  words: { word: string; start_s: number; end_s: number; success: boolean; p_align: number }[];
};
export async function getCreatorSunoStatus(signal?: AbortSignal) {
  return (await creatorRequest<{ok: true; data: CreatorSunoStatus}>('suno-status', {}, {signal})).data;
}
export async function getCreatorSunoUsage(signal?: AbortSignal) {
  return (await creatorRequest<{ok: true; data: CreatorSunoUsage}>('suno-usage', {}, {signal})).data;
}
export async function getCreatorSunoAudio(clipId: string, signal?: AbortSignal) {
  return (await creatorRequest<{ok: true; data: CreatorSunoAudio}>('suno-audio', {clip_id:clipId}, {signal})).data;
}
export async function requestCreatorSunoAlignment(clipId: string, signal?: AbortSignal) {
  return (await creatorRequest<{ok: true; data: CreatorSunoAlignment}>('suno-alignment', {}, {
    method: 'POST', signal, body: JSON.stringify({clip_id:clipId,consent:true})
  })).data;
}
