// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { AtlasOrchestrator, InMemoryPersistence } from '../../packages/ai-core/src';
import { ToolExecutor, handleMcpRequest, toolIds, toolPermission, visibleToolIds } from '../../packages/atlas-mcp/src';
import type { AtlasActor } from '../../packages/governance/src';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };

const VIDEOS_TOOL_IDS = [
  'atlas.videos.list',
  'atlas.videos.read',
  'atlas.videos.assets',
  'atlas.videos.recordings',
  'atlas.videos.providers',
  'atlas.videos.preview',
] as const;

const analyst: AtlasActor = {
  actorId: 'atlas-gemini-analyst',
  kind: 'agent',
  scope,
  permissions: ['ai.videos.read'],
};

const reader: AtlasActor = {
  actorId: 'atlas-openai-reader',
  kind: 'agent',
  scope,
  permissions: ['ai.intelligence.providers'],
};

function executorWithVideos(operations: Record<string, unknown> = {}) {
  const persistence = new InMemoryPersistence();
  const orchestrator = new AtlasOrchestrator({ persistence });
  return new ToolExecutor({ orchestrator, persistence, operations: operations as never });
}

describe('ATLAS Videos hub tools', () => {
  it('registers exactly six read-only atlas.videos.* tools (24 tools total)', () => {
    for (const id of VIDEOS_TOOL_IDS) expect(toolIds).toContain(id);
    expect(toolIds).toHaveLength(24);
    for (const id of VIDEOS_TOOL_IDS) expect(toolPermission[id]).toBe('ai.videos.read');
  });

  it('lists the six video tools with descriptions and input schemas for the analyst', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { actor: analyst },
    );
    const tools = (response as { result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> } }).result.tools;
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(VIDEOS_TOOL_IDS));
    expect(tools).toHaveLength(6);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema.type).toBe('object');
    }
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema])) as Record<string, Record<string, any>>;
    expect(byName['atlas.videos.list'].properties.status.enum).toContain('completed');
    expect(byName['atlas.videos.read'].required).toEqual(['production_id']);
    expect(byName['atlas.videos.preview'].properties.asset_id).toBeDefined();
    expect(byName['atlas.videos.preview'].properties.recording_id).toBeDefined();
    expect(byName['atlas.videos.providers'].properties).toEqual({});
  });

  it('shows the video tools only to actors with ai.videos.read', () => {
    for (const id of VIDEOS_TOOL_IDS) expect(visibleToolIds(analyst)).toContain(id);
    for (const id of VIDEOS_TOOL_IDS) expect(visibleToolIds(reader)).not.toContain(id);
  });

  it('executes a video tool through the executor when a service is configured', async () => {
    const executor = executorWithVideos({
      videosProviders: async () => ({ ok: true, organization_id: 'org-a', providers: [], native: { configured: false } }),
    });
    const result = await executor.execute('atlas.videos.providers', {}, analyst) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.organization_id).toBe('org-a');
  });

  it('fails closed when the videos adapter is not configured', async () => {
    const executor = executorWithVideos();
    await expect(executor.execute('atlas.videos.list', {}, analyst)).rejects.toThrowError(
      /ATLAS videos adapter is not configured/,
    );
  });

  it('denies a video tool by actor policy and reports the denial for audit', async () => {
    const denials: Array<{ actorId: string; toolId: string }> = [];
    const persistence = new InMemoryPersistence();
    const orchestrator = new AtlasOrchestrator({ persistence });
    // The actor holds the governance permission, so authorize passes and the
    // per-actor policy is the layer that denies: this isolates the policy check.
    const executor = new ToolExecutor({
      orchestrator,
      persistence,
      operations: { videosList: async () => ({ ok: true }) },
      actorPolicies: { 'atlas-gemini-analyst': { tools: ['atlas.task.read'] } },
      onPolicyDenial: async (info) => {
        denials.push({ actorId: info.actor.actorId, toolId: info.toolId });
      },
    });
    await expect(executor.execute('atlas.videos.list', {}, analyst)).rejects.toThrowError(
      /denied by actor policy/,
    );
    expect(denials).toEqual([{ actorId: 'atlas-gemini-analyst', toolId: 'atlas.videos.list' }]);
  });

  it('rejects unknown video tools at the protocol layer', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'atlas.videos.fake', arguments: {} } },
      { actor: analyst, executor: executorWithVideos() },
    );
    expect(response?.error).toMatchObject({ code: -32602 });
  });

  it('returns a protocol error when an unauthorized actor calls a video tool', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'atlas.videos.list', arguments: {} } },
      { actor: reader, executor: executorWithVideos({ videosList: async () => ({ ok: true }) }) },
    );
    expect(response?.error).toMatchObject({ code: -32001 });
  });
});
