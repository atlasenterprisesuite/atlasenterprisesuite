import { requireCreatorPermission } from '../../../packages/creator/permissions.ts';
import { adaptProviderToCreativeEngine } from '../../../packages/creator/creative_engine.ts';
import { compilePromptExport, PROMPT_EXPORT_ENGINE } from '../../../packages/creator/prompt_engine.ts';
import type { CreativePlan } from '../../../packages/creator/creative_plan.ts';
import type { ContentWorkspaceState } from '../../../packages/creator/content_intelligence.ts';
import type { WebLaunchBlueprint } from '../../../packages/creator/web_launch.ts';
import type { CreatorPermission, ProductionSpec, ProviderId } from '../../../packages/creator/types.ts';
import { validateImageEditRequest, type ImageEditRequest } from '../../../packages/creator/image_edit.ts';
import { validateProductionSpec } from '../../../packages/creator/validator.ts';
import { generateSpatialObjPreview, parseSpatialPrimitive, type SpatialRequest } from '../../../packages/creator/spatial_forge.ts';
import { resolveCreatorContext, type CreatorContext } from './_shared/context.ts';
import {
  createCreatorRecordingDownload,
  creatorRecordingReadiness,
  listCreatorRecordings,
  uploadCreatorRecording
} from './_shared/recordings.ts';
import { creatorError, creatorErrorResponse, optionsResponse, withCors } from './_shared/errors.ts';
import { executeOpenAiImageEdit, openAiImageEngineReadiness } from './_shared/openai_image.ts';
import { elevenLabsMusic, elevenLabsMusicGenerate, elevenLabsMusicReadiness } from './_shared/elevenlabs_music.mjs';
import {
  createAssetPreview,
  getContentWorkspace,
  getCreativePlan,
  getWebLaunchBlueprint,
  getProduction,
  listAssets,
  listContentWorkspaces,
  listCreativePlans,
  listWebLaunchBlueprints,
  listProductions,
  listProviderReadiness,
  saveContentWorkspace,
  saveCreativePlan,
  saveWebLaunchBlueprint,
  saveProduction,
  writeCreatorAudit
} from './_shared/repository.ts';

const VERSION = '2026-10-06.3';
const ELEVENLABS_API_KEY = Deno.env.get('ELEVENLABS_API_KEY') || '';
const IMAGE_EDIT_MAX_BYTES = 15 * 1024 * 1024;
const IMAGE_EDIT_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PROVIDER_IDS = new Set<ProviderId>(['seedance', 'veo', 'kling', 'wan', 'minimax']);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

async function bodyJson(req: Request): Promise<Record<string, any>> {
  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid');
    return body as Record<string, any>;
  } catch {
    throw creatorError('invalid_json', 400);
  }
}

function requirePermission(ctx: CreatorContext, permission: CreatorPermission) {
  try {
    requireCreatorPermission(ctx.permissions, permission);
  } catch {
    throw creatorError('authorization_denied', 403);
  }
}

function productionIdFrom(url: URL, body?: Record<string, any>) {
  return String(body?.production_id || body?.productionId || url.searchParams.get('production_id') || url.searchParams.get('id') || '').trim();
}

function workspaceIdFrom(url: URL, body?: Record<string, any>) {
  return String(body?.workspace_id || body?.workspaceId || url.searchParams.get('workspace_id') || url.searchParams.get('id') || '').trim();
}

function creativePlanIdFrom(url: URL, body?: Record<string, any>) {
  return String(body?.creative_plan_id || body?.creativePlanId || url.searchParams.get('creative_plan_id') || url.searchParams.get('id') || '').trim();
}

function webLaunchBlueprintIdFrom(url: URL, body?: Record<string, any>) {
  return String(body?.blueprint_id || body?.blueprintId || url.searchParams.get('blueprint_id') || url.searchParams.get('id') || '').trim();
}

async function creatorContext(req: Request, permission: CreatorPermission) {
  const ctx = await resolveCreatorContext(req);
  requirePermission(ctx, permission);
  return ctx;
}

async function handleReadiness(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  const [providers, musicEngine] = await Promise.all([
    listProviderReadiness(ctx.orgId),
    elevenLabsMusicReadiness(ELEVENLABS_API_KEY)
  ]);
  return json({
    ok: true,
    service: 'atlas-creator',
    version: VERSION,
    organization_id: ctx.orgId,
    role: ctx.role,
    permissions: ctx.permissions,
    providers,
    music_engine: musicEngine,
    generation_enabled: providers.some(provider => provider.connectionState === 'ready') || musicEngine.ready,
    checked_at: new Date().toISOString()
  });
}

async function handleProviders(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  return json({ ok: true, providers: await listProviderReadiness(ctx.orgId) });
}

async function handleEngines(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  const [providers, musicEngine] = await Promise.all([
    listProviderReadiness(ctx.orgId),
    elevenLabsMusicReadiness(ELEVENLABS_API_KEY)
  ]);
  return json({
    ok: true,
    engines: [PROMPT_EXPORT_ENGINE, musicEngine, ...providers.map(adaptProviderToCreativeEngine)]
  });
}

async function handlePromptExport(req: Request) {
  const ctx = await creatorContext(req, 'creator.write');
  const body = await bodyJson(req);
  let promptPackage;
  try {
    promptPackage = compilePromptExport({
      mediaKind: body.media_kind,
      brief: String(body.brief || ''),
      aspectRatio: body.aspect_ratio ? String(body.aspect_ratio) : undefined,
      destination: body.destination ? String(body.destination) : undefined,
      language: body.language ? String(body.language) : undefined,
      negativeConstraints: Array.isArray(body.negative_constraints)
        ? body.negative_constraints.map((value: unknown) => String(value))
        : undefined,
      accessibility: body.accessibility && typeof body.accessibility === 'object'
        ? {
            captions: body.accessibility.captions === true,
            transcript: body.accessibility.transcript === true,
            altText: body.accessibility.altText === true,
            audioDescription: body.accessibility.audioDescription === true
          }
        : undefined
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'creative_brief_too_short') {
      throw creatorError('creative_brief_too_short', 422);
    }
    throw error;
  }
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.prompt.exported', null, {
    media_kind: promptPackage.mediaKind,
    engine_id: promptPackage.engineId
  });
  return json({ ok: true, prompt_package: promptPackage });
}


async function handleMusicGenerate(req: Request) {
  const ctx = await creatorContext(req, 'creator.generate');
  const body = await bodyJson(req);
  const prompt = String(body.prompt || body.brief || '').trim();
  const durationSeconds = Number(body.duration_seconds ?? 60);
  const instrumental = body.instrumental !== false;
  if (prompt.length < 8 || prompt.length > 4100) throw creatorError('music_prompt_invalid', 422);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 3 || durationSeconds > 600) {
    throw creatorError('music_duration_invalid', 422);
  }

  const readiness = await elevenLabsMusicReadiness(ELEVENLABS_API_KEY);
  if (!readiness.ready) throw creatorError('music_engine_not_ready', 409);

  const requestId = crypto.randomUUID();
  const metadata = {
    request_id: requestId,
    provider: 'elevenlabs',
    engine_id: elevenLabsMusic.engineId,
    model: elevenLabsMusic.model,
    prompt_characters: prompt.length,
    duration_seconds: durationSeconds,
    instrumental
  };
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.music.requested', null, metadata);
  const response = await elevenLabsMusicGenerate(ELEVENLABS_API_KEY, {
    prompt,
    durationSeconds,
    instrumental
  });
  try {
    await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.music.accepted', null, {
      ...metadata,
      song_id: response.headers.get('x-atlas-song-id') || null
    });
  } catch (error) {
    await response.body?.cancel();
    throw error;
  }
  return response;
}

async function handleProductions(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  return json({ ok: true, productions: await listProductions(ctx.orgId) });
}

async function handleProduction(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const productionId = productionIdFrom(url);
  if (!productionId) throw creatorError('production_id_required', 422);
  return json({ ok: true, production: await getProduction(ctx.orgId, productionId) });
}

async function handleSave(req: Request) {
  const ctx = await creatorContext(req, 'creator.write');
  const body = await bodyJson(req);
  const spec = body.spec as ProductionSpec | undefined;
  if (!spec || typeof spec !== 'object' || !spec.id) throw creatorError('production_spec_required', 422);
  const normalizedSpec: ProductionSpec = {
    ...spec,
    organizationId: ctx.orgId,
    createdByUserId: spec.createdByUserId || ctx.userId
  };
  const expectedVersion = Number.isInteger(body.expected_version) ? Number(body.expected_version) : undefined;
  const saved = await saveProduction(ctx, normalizedSpec, expectedVersion);
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.director.saved', String(saved.id), {
    production_id: saved.id,
    status: saved.status,
    version: saved.version
  });
  return json({ ok: true, production: saved });
}

async function handleContentWorkspaces(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  return json({ ok: true, workspaces: await listContentWorkspaces(ctx.orgId) });
}

async function handleContentWorkspace(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const workspaceId = workspaceIdFrom(url);
  if (!workspaceId) throw creatorError('workspace_id_required', 422);
  return json({ ok: true, workspace: await getContentWorkspace(ctx.orgId, workspaceId) });
}

async function handleContentSave(req: Request) {
  const ctx = await creatorContext(req, 'creator.write');
  const body = await bodyJson(req);
  const workspace = body.workspace as ContentWorkspaceState | undefined;
  if (!workspace || typeof workspace !== 'object' || !workspace.id) {
    throw creatorError('content_workspace_required', 422);
  }
  const expectedVersion = Number.isInteger(body.expected_version)
    ? Number(body.expected_version)
    : Number(workspace.version || 0);
  const saved = await saveContentWorkspace(ctx, workspace, expectedVersion);
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.content.saved', String(saved.id), {
    workspace_id: saved.id,
    version: saved.version
  });
  return json({ ok: true, workspace: saved });
}

async function handleWebLaunchBlueprints(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  return json({ ok: true, blueprints: await listWebLaunchBlueprints(ctx.orgId) });
}

async function handleWebLaunchBlueprint(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const blueprintId = webLaunchBlueprintIdFrom(url);
  if (!blueprintId) throw creatorError('web_launch_blueprint_id_required', 422);
  return json({ ok: true, blueprint: await getWebLaunchBlueprint(ctx.orgId, blueprintId) });
}

async function handleWebLaunchBlueprintSave(req: Request) {
  const ctx = await creatorContext(req, 'creator.write');
  const body = await bodyJson(req);
  const blueprint = body.blueprint as WebLaunchBlueprint | undefined;
  if (!blueprint || typeof blueprint !== 'object' || !blueprint.id) {
    throw creatorError('web_launch_blueprint_required', 422);
  }
  const expectedVersion = Number.isInteger(body.expected_version)
    ? Number(body.expected_version)
    : Number(blueprint.version || 0);
  const saved = await saveWebLaunchBlueprint(ctx, blueprint, expectedVersion);
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.web_launch.saved', String(saved.id), {
    blueprint_id: saved.id,
    version: saved.version
  });
  return json({ ok: true, blueprint: saved });
}

async function handleCreativePlans(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  return json({ ok: true, creative_plans: await listCreativePlans(ctx.orgId) });
}

async function handleCreativePlan(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const planId = creativePlanIdFrom(url);
  if (!planId) throw creatorError('creative_plan_id_required', 422);
  return json({ ok: true, creative_plan: await getCreativePlan(ctx.orgId, planId) });
}

async function handleCreativePlanSave(req: Request) {
  const ctx = await creatorContext(req, 'creator.write');
  const body = await bodyJson(req);
  const plan = body.creative_plan as CreativePlan | undefined;
  if (!plan || typeof plan !== 'object' || !plan.id) {
    throw creatorError('creative_plan_required', 422);
  }
  const expectedVersion = Number.isInteger(body.expected_version)
    ? Number(body.expected_version)
    : Number(plan.version || 0);
  const saved = await saveCreativePlan(ctx, plan, expectedVersion);
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.plan.saved', String(saved.id), {
    creative_plan_id: saved.id,
    media_kinds: saved.media_kinds,
    version: saved.version
  });
  return json({ ok: true, creative_plan: saved });
}

async function handleAssets(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const productionId = productionIdFrom(url) || undefined;
  return json({ ok: true, assets: await listAssets(ctx.orgId, productionId) });
}

async function handleAssetPreview(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const assetId = String(url.searchParams.get('asset_id') || '').trim();
  if (!assetId) throw creatorError('asset_id_required', 422);
  const result = await createAssetPreview(ctx.orgId, assetId);
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.asset.previewed', assetId, {
    asset_id: assetId,
    expires_in: result.expiresIn
  });
  return json({
    ok: true,
    asset: result.asset,
    signed_url: result.signedUrl,
    expires_in: result.expiresIn
  });
}

async function handleRecordingReadiness(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  const storage = await creatorRecordingReadiness();
  const canUpload = ctx.permissions.includes('creator.admin') || ctx.permissions.includes('creator.write');
  return json({
    ok: true,
    service: 'atlas-creator-recordings',
    organization_id: ctx.orgId,
    connected: storage.connected,
    reason: storage.reason,
    upload_allowed: canUpload,
    bucket: storage.connected ? 'atlas-creator-recordings' : null,
    checked_at: new Date().toISOString()
  });
}

async function handleRecordingUpload(req: Request) {
  const ctx = await creatorContext(req, 'creator.write');
  const form = await req.formData().catch(() => { throw creatorError('invalid_form_data', 400); });
  const files = form.getAll('recording').filter((value): value is File => value instanceof File);
  if (files.length !== 1) throw creatorError('recording_required', 422);
  const language = String(form.get('language') || '').trim();
  if (language !== 'es' && language !== 'en') throw creatorError('recording_language_invalid', 422);
  const durationRaw = String(form.get('duration_seconds') || '').trim();
  const durationSeconds = durationRaw ? Number(durationRaw) : null;
  if (durationSeconds !== null && (!Number.isFinite(durationSeconds) || durationSeconds < 0)) {
    throw creatorError('recording_duration_invalid', 422);
  }
  const recording = await uploadCreatorRecording(ctx, {
    file: files[0],
    language,
    durationSeconds
  });
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.teleprompter.recording_saved', String(recording.id), {
    recording_id: recording.id,
    language,
    mime_type: recording.mime_type,
    file_size_bytes: recording.file_size_bytes,
    duration_seconds: recording.duration_seconds
  });
  return json({ ok: true, recording }, 201);
}

async function handleRecordingDownload(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const recordingId = String(url.searchParams.get('recording_id') || '').trim();
  if (!recordingId) throw creatorError('recording_id_required', 422);
  const result = await createCreatorRecordingDownload(ctx, recordingId);
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.teleprompter.recording_downloaded', recordingId, {
    recording_id: recordingId,
    expires_in: result.expiresIn
  });
  return json({
    ok: true,
    recording: result.recording,
    signed_url: result.signedUrl,
    expires_in: result.expiresIn
  });
}

async function handleRecordings(req: Request, url: URL) {
  const ctx = await creatorContext(req, 'creator.read');
  const limitRaw = url.searchParams.get('limit');
  const offsetRaw = url.searchParams.get('offset');
  const limit = limitRaw === null ? 50 : Number(limitRaw);
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
    throw creatorError('invalid_pagination', 400);
  }
  const recordings = await listCreatorRecordings(ctx.orgId, { limit, offset });
  return json({ ok: true, recordings, limit, offset, count: recordings.length });
}

async function handleImageEditReadiness(req: Request) {
  const ctx = await creatorContext(req, 'creator.read');
  const engine = await openAiImageEngineReadiness();
  return json({
    ok: true,
    service: 'atlas-creator',
    version: VERSION,
    organization_id: ctx.orgId,
    engine,
    checked_at: new Date().toISOString()
  });
}

async function handleImageEdit(req: Request) {
  const ctx = await creatorContext(req, 'creator.generate');
  const form = await req.formData().catch(() => { throw creatorError('invalid_form_data', 400); });
  const files = form.getAll('source').filter((value): value is File => value instanceof File);
  if (files.length !== 1) throw creatorError('image_source_required', 422);
  const source = files[0];
  if (!IMAGE_EDIT_MIME_TYPES.has(source.type)) throw creatorError('image_source_type_invalid', 415);
  if (source.size <= 0 || source.size > IMAGE_EDIT_MAX_BYTES) throw creatorError('image_source_size_invalid', 413);

  const requestRaw = String(form.get('request') || '').trim();
  if (!requestRaw) throw creatorError('image_edit_request_required', 422);

  let imageEditRequestRaw: unknown;
  try {
    imageEditRequestRaw = JSON.parse(requestRaw) as unknown;
  } catch {
    throw creatorError('image_edit_request_invalid', 422);
  }

  const validation = validateImageEditRequest(imageEditRequestRaw);
  if (!validation.ok) throw creatorError(validation.error, 422);
  const imageEditRequest = imageEditRequestRaw as ImageEditRequest;
  const readiness = await openAiImageEngineReadiness();

  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.image.edit.requested', null, {
    source_mime_type: source.type,
    source_size_bytes: source.size,
    point_count: imageEditRequest.points.length,
    preserve_identity: imageEditRequest.preserveIdentity,
    aspect_ratio: imageEditRequest.aspectRatio,
    visibility: imageEditRequest.visibility,
    image_engine_ready: readiness.ready,
    engine_id: readiness.engineId
  });

  if (!readiness.ready) throw creatorError('image_engine_not_ready', 409);
  const result = await executeOpenAiImageEdit(ctx, source, imageEditRequest);
  return json({
    ok: true,
    asset: result.asset,
    signed_url: result.signedUrl,
    production_id: result.production.id,
    generation_job_id: result.job.id,
    engine: result.engine
  }, 201);
}

async function handleSpatialPreview(req: Request) {
  // creatorContext resolves identity, active membership and creator.generate
  // on the server. Never accept tenant/actor/permission assertions in JSON.
  const ctx = await creatorContext(req, 'creator.generate');
  // Cap streamed request bytes, not just Content-Length (which may be absent).
  // This endpoint only accepts a tiny JSON object with one primitive name.
  const maxPayloadBytes = 2048;
  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader && (!/^\d+$/.test(lengthHeader) || Number(lengthHeader) > maxPayloadBytes)) {
    throw creatorError('spatial_request_too_large', 413);
  }
  if (!req.body) throw creatorError('spatial_preview_unsupported', 422);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxPayloadBytes) {
        await reader.cancel();
        throw creatorError('spatial_request_too_large', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const payloadBytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) { payloadBytes.set(chunk, offset); offset += chunk.byteLength; }
  let body: Record<string, unknown>;
  try {
    const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes));
    if (!decoded || Array.isArray(decoded) || typeof decoded !== 'object' ||
        Object.keys(decoded).length !== 1 || !Object.hasOwn(decoded, 'prompt')) {
      throw new Error('invalid_shape');
    }
    body = decoded as Record<string, unknown>;
  } catch {
    throw creatorError('spatial_preview_unsupported', 422);
  }
  if (typeof body.prompt !== 'string' || !parseSpatialPrimitive(body.prompt)) {
    throw creatorError('spatial_preview_unsupported', 422);
  }
  const request: SpatialRequest = {
    source: { kind: 'text', prompt: body.prompt },
    format: 'obj',
    material: 'none',
    quality: 'preview'
  };
  const result = generateSpatialObjPreview(request, {
    tenantId: ctx.orgId, // ATLAS current dual-scope tenant/org convention
    orgId: ctx.orgId,
    actorId: ctx.userId,
    hasGeneratePermission: ctx.permissions.includes('creator.generate'),
    // Exact bounded function is loaded in this Edge runtime: no GPU/provider.
    nativePreviewVerified: true
  });
  // No generated item is recorded as an asset: this is an audited, ephemeral
  // original OBJ primitive. Audit failure stops delivery.
  await writeCreatorAudit(ctx.orgId, ctx.userId, 'creator.spatial.previewed', null, {
    primitive: result.primitive,
    vertex_count: result.vertexCount,
    triangle_count: result.triangleCount,
    engine: result.provenance,
    storage_state: 'not-persisted',
    external_provider_called: false,
    billed_cost_cents: 0
  });
  return json({
    ok: true,
    file_name: result.fileName,
    mime_type: result.mimeType,
    provenance: result.provenance,
    primitive: result.primitive,
    vertex_count: result.vertexCount,
    triangle_count: result.triangleCount,
    obj_content: result.content,
    persisted: false,
    billable: false
  });
}

async function handleSubmit(req: Request): Promise<never> {
  const ctx = await creatorContext(req, 'creator.generate');
  const body = await bodyJson(req);
  const productionId = productionIdFrom(new URL(req.url), body);
  if (!productionId) throw creatorError('production_id_required', 422);
  const row: any = await getProduction(ctx.orgId, productionId);
  const spec = row.production_spec_json as ProductionSpec | undefined;
  if (!spec || typeof spec !== 'object') throw creatorError('production_spec_invalid', 409);

  const requestedProvider = String(body.provider_id || spec.providerPreference || '').trim() as ProviderId;
  if (!PROVIDER_IDS.has(requestedProvider)) throw creatorError('provider_required', 422);
  const providers = await listProviderReadiness(ctx.orgId);
  const provider = providers.find(item => item.providerId === requestedProvider) || null;
  if (!provider || provider.connectionState !== 'ready' || !provider.capability) {
    throw creatorError('provider_not_ready', 409);
  }
  const validation = validateProductionSpec(spec, provider.capability);
  if (validation.status === 'blocking') {
    throw creatorError('production_blocked', 409);
  }
  throw creatorError('provider_adapter_not_configured', 503);
}

async function route(req: Request) {
  const url = new URL(req.url);
  const api = String(url.searchParams.get('api') || '').trim();
  if (api === 'readiness') return handleReadiness(req);
  if (api === 'providers') return handleProviders(req);
  if (api === 'engines' && req.method === 'GET') return handleEngines(req);
  if (api === 'prompt-export' && req.method === 'POST') return handlePromptExport(req);
  if (api === 'spatial-preview' && req.method === 'POST') return handleSpatialPreview(req);
  if (api === 'music-generate' && req.method === 'POST') return handleMusicGenerate(req);
  if (api === 'productions') return handleProductions(req);
  if (api === 'production') return handleProduction(req, url);
  if (api === 'save') return handleSave(req);
  if (api === 'content-workspaces') return handleContentWorkspaces(req);
  if (api === 'content-workspace') return handleContentWorkspace(req, url);
  if (api === 'content-save') return handleContentSave(req);
  if (api === 'web-launch-blueprints' && req.method === 'GET') return handleWebLaunchBlueprints(req);
  if (api === 'web-launch-blueprint' && req.method === 'GET') return handleWebLaunchBlueprint(req, url);
  if (api === 'web-launch-save' && req.method === 'POST') return handleWebLaunchBlueprintSave(req);
  if (api === 'creative-plans' && req.method === 'GET') return handleCreativePlans(req);
  if (api === 'creative-plan' && req.method === 'GET') return handleCreativePlan(req, url);
  if (api === 'creative-plan-save' && req.method === 'POST') return handleCreativePlanSave(req);
  if (api === 'assets') return handleAssets(req, url);
  if (api === 'asset-preview' && req.method === 'GET') return handleAssetPreview(req, url);
  if (api === 'image-edit-readiness' && req.method === 'GET') return handleImageEditReadiness(req);
  if (api === 'image-edit' && req.method === 'POST') return handleImageEdit(req);
  if (api === 'recording-readiness' && req.method === 'GET') return handleRecordingReadiness(req);
  if (api === 'recording-upload' && req.method === 'POST') return handleRecordingUpload(req);
  if (api === 'recording-download' && req.method === 'GET') return handleRecordingDownload(req, url);
  if (api === 'recordings' && req.method === 'GET') return handleRecordings(req, url);
  if (api === 'submit') return handleSubmit(req);
  return json({ ok: false, error: 'not_found' }, 404);
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return optionsResponse(origin);
  try {
    return withCors(await route(req), origin);
  } catch (error) {
    return withCors(creatorErrorResponse(error), origin);
  }
});
