import { describe, expect, it, vi } from 'vitest';
import { AtlasOrchestrator, InMemoryPersistence } from '../../packages/ai-core/src';
import { ToolExecutor, handleMcpRequest, toolIds, visibleToolIds } from '../../packages/atlas-mcp/src';
import type { AtlasActor } from '../../packages/governance/src';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };

const analyst: AtlasActor = {
  actorId: 'atlas-gemini-analyst',
  kind: 'agent',
  scope,
  permissions: ['ai.task.read', 'ai.repo.read', 'ai.ci.read', 'ai.audit.read', 'ai.review.submit', 'ai.intelligence.use', 'ai.intelligence.providers'],
};
const reader: AtlasActor = {
  actorId: 'atlas-openai-reader',
  kind: 'agent',
  scope,
  permissions: ['ai.task.read', 'ai.repo.read', 'ai.ci.read', 'ai.audit.read', 'ai.review.submit', 'ai.intelligence.providers'],
};

function executorWithIntelligence() {
  const persistence = new InMemoryPersistence();
  const orchestrator = new AtlasOrchestrator({ persistence });
  return new ToolExecutor({
    orchestrator,
    persistence,
    operations: {
      intelligenceAsk: async (args) => ({ ok: true, tool: 'atlas.intelligence.ask', message: args.message }),
      intelligenceCouncil: async (args) => ({ ok: true, tool: 'atlas.intelligence.council', message: args.message }),
      intelligenceProviders: async () => ({ ok: true, tool: 'atlas.intelligence.providers', providers: [] }),
    },
  });
}

describe('Megaorchestrator MCP intelligence tools', () => {
  it('registers the three intelligence tools in the central hub registry', () => {
    expect(toolIds).toContain('atlas.intelligence.ask');
    expect(toolIds).toContain('atlas.intelligence.council');
    expect(toolIds).toContain('atlas.intelligence.providers');
    // 18 tools before the atlas.videos.* namespace (6 tools) was added.
    expect(toolIds).toHaveLength(24);
  });

  it('shows the intelligence tools only to actors with the intelligence permission', () => {
    expect(visibleToolIds(analyst)).toContain('atlas.intelligence.ask');
    expect(visibleToolIds(analyst)).toContain('atlas.intelligence.council');
    expect(visibleToolIds(analyst)).toContain('atlas.intelligence.providers');
    expect(visibleToolIds(reader)).not.toContain('atlas.intelligence.ask');
    expect(visibleToolIds(reader)).not.toContain('atlas.intelligence.council');
    expect(visibleToolIds(reader)).toContain('atlas.intelligence.providers');
  });

  it('lists the intelligence tools through tools/list for the analyst', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { actor: analyst },
    );
    expect(JSON.stringify(response)).toContain('atlas.intelligence.ask');
    expect(JSON.stringify(response)).toContain('atlas.intelligence.council');
    expect(JSON.stringify(response)).toContain('atlas.intelligence.providers');
  });

  it('calls ask and council through the executor operations', async () => {
    const executor = executorWithIntelligence();
    const ask = await executor.execute('atlas.intelligence.ask', { message: 'Hola' }, analyst);
    expect(ask).toMatchObject({ tool: 'atlas.intelligence.ask' });
    const council = await executor.execute('atlas.intelligence.council', { message: 'Compara' }, analyst);
    expect(council).toMatchObject({ tool: 'atlas.intelligence.council' });
    const providers = await executor.execute('atlas.intelligence.providers', {}, analyst);
    expect(providers).toMatchObject({ tool: 'atlas.intelligence.providers' });
  });

  it('fails closed when the intelligence adapter is not configured', async () => {
    const persistence = new InMemoryPersistence();
    const orchestrator = new AtlasOrchestrator({ persistence });
    const executor = new ToolExecutor({ orchestrator, persistence });
    await expect(executor.execute('atlas.intelligence.ask', { message: 'Hola' }, analyst)).rejects.toThrowError(
      /intelligence adapter is not configured/,
    );
  });

  it('denies the tool by actor policy and reports the denial for audit', async () => {
    const denials: Array<{ actorId: string; toolId: string }> = [];
    const persistence = new InMemoryPersistence();
    const orchestrator = new AtlasOrchestrator({ persistence });
    // The actor holds the governance permission, so authorize passes and the
    // per-actor policy is the layer that denies: this isolates the policy check.
    const permittedReader: AtlasActor = {
      ...reader,
      permissions: [...reader.permissions, 'ai.intelligence.use'],
    };
    const executor = new ToolExecutor({
      orchestrator,
      persistence,
      operations: { intelligenceAsk: async () => ({ ok: true }) },
      onPolicyDenial: async (info) => {
        denials.push({ actorId: info.actor.actorId, toolId: info.toolId });
      },
    });
    await expect(executor.execute('atlas.intelligence.ask', { message: 'Hola' }, permittedReader)).rejects.toThrowError(
      /denied by actor policy/,
    );
    expect(denials).toEqual([{ actorId: 'atlas-openai-reader', toolId: 'atlas.intelligence.ask' }]);
  });

  it('rejects unknown tools at the protocol layer', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'atlas.intelligence.fake', arguments: {} } },
      { actor: analyst, executor: executorWithIntelligence() },
    );
    expect(response?.error).toMatchObject({ code: -32602 });
  });

  it('returns a protocol error when an unauthorized actor calls an intelligence tool', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'atlas.intelligence.ask', arguments: { message: 'Hola' } } },
      { actor: reader, executor: executorWithIntelligence() },
    );
    expect(response?.error).toMatchObject({ code: -32001 });
  });
});
