// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAtlasCloudMcpServer } from '../../supabase/functions/_shared/atlas-cloud-mcp-server';
import {
  CLOUD_MCP_PROTOCOL_VERSION,
  CLOUD_MCP_SERVER_INFO,
  CLOUD_MCP_TOOLS,
  executeCloudMcpTool,
  validateCloudMcpArgs
} from '../../supabase/functions/_shared/atlas-cloud-mcp';

type Executor = (name: string, args: Record<string, unknown>) => Promise<unknown>;

async function linkedPair(scopes: string[], executor: Executor) {
  const server = createAtlasCloudMcpServer({ scopes, execute: executor });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'atlas-cloud-mcp-test', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { server, client };
}

const PROJECT_ID = '11111111-2222-4333-8444-555555555555';

describe('ATLAS Cloud MCP (official SDK, read-only)', () => {
  it('initializes with protocol 2025-11-25 and atlas-cloud-mcp serverInfo', async () => {
    expect(CLOUD_MCP_PROTOCOL_VERSION).toBe('2025-11-25');
    expect(CLOUD_MCP_SERVER_INFO).toEqual({ name: 'atlas-cloud-mcp', version: '0.1.0' });
    const executor = vi.fn(async () => ({ ok: true }));
    const { server, client } = await linkedPair(['cloud.resources.read'], executor);
    try {
      expect(client.getServerVersion()).toEqual({ name: 'atlas-cloud-mcp', version: '0.1.0' });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('lists exactly the 4 read-only tools with closed schemas', async () => {
    expect(CLOUD_MCP_TOOLS.map((tool) => tool.name)).toEqual([
      'atlas.cloud.resources',
      'atlas.cloud.observability',
      'atlas.cloud.project',
      'atlas.cloud.domain_verify'
    ]);
    expect(CLOUD_MCP_TOOLS.every((tool) => tool.annotations.readOnlyHint)).toBe(true);
    expect(CLOUD_MCP_TOOLS.every((tool) => tool.inputSchema.additionalProperties === false)).toBe(true);
    const executor = vi.fn(async () => ({ ok: true }));
    const { server, client } = await linkedPair(['cloud.resources.read'], executor);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        'atlas.cloud.resources',
        'atlas.cloud.observability',
        'atlas.cloud.project',
        'atlas.cloud.domain_verify'
      ]);
      expect(listed.tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
      expect(listed.tools.every((tool) => tool.inputSchema.additionalProperties === false)).toBe(true);
      const project = listed.tools.find((tool) => tool.name === 'atlas.cloud.project');
      expect(project?.inputSchema.required).toEqual(['projectId']);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('calls atlas.cloud.resources through the executor and returns its result', async () => {
    const executor = vi.fn(async () => ({ ok: true, projects: [], services: [] }));
    const { server, client } = await linkedPair(['cloud.resources.read'], executor);
    try {
      const result = await client.callTool({ name: 'atlas.cloud.resources', arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(executor).toHaveBeenCalledTimes(1);
      expect(executor).toHaveBeenCalledWith('atlas.cloud.resources', {});
      const structured = (result as { structuredContent?: unknown }).structuredContent as { ok: boolean };
      expect(structured.ok).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('rejects an invalid projectId before execution', async () => {
    const executor = vi.fn(async () => ({ ok: true }));
    const { server, client } = await linkedPair(['cloud.project.read'], executor);
    try {
      const result = await client.callTool({ name: 'atlas.cloud.project', arguments: { projectId: 'not-a-uuid' } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('invalid_project_id');
      expect(executor).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
    expect(() => validateCloudMcpArgs('atlas.cloud.project', { projectId: 'not-a-uuid' })).toThrow('invalid_project_id');
  });

  it('rejects unknown and write tools without executing anything', async () => {
    const executor = vi.fn(async () => ({ ok: true }));
    const { server, client } = await linkedPair(['cloud.resources.read'], executor);
    try {
      const result = await client.callTool({ name: 'atlas.cloud.project_create', arguments: {} });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/not found/i);
      expect(executor).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
    await expect(executeCloudMcpTool({
      name: 'cloud-project-create',
      args: {},
      scopes: ['cloud.resources.read'],
      execute: executor
    })).rejects.toThrow('tool_not_found');
    await expect(executeCloudMcpTool({
      name: 'atlas.cloud.project_create',
      args: {},
      scopes: ['cloud.resources.read'],
      execute: executor
    })).rejects.toThrow('tool_not_found');
  });

  it('rejects injected arguments before execution', async () => {
    expect(() => validateCloudMcpArgs('atlas.cloud.resources', JSON.parse('{"__proto__":"x"}')))
      .toThrow('forbidden_argument');
    expect(() => validateCloudMcpArgs('atlas.cloud.project', { projectId: PROJECT_ID, organizationId: 'other' }))
      .toThrow('forbidden_argument');
    expect(() => validateCloudMcpArgs('atlas.cloud.project', { projectId: PROJECT_ID, org_id: 'other' }))
      .toThrow('forbidden_argument');
    const executor = vi.fn(async () => ({ ok: true }));
    const { server, client } = await linkedPair(['cloud.resources.read'], executor);
    try {
      const result = await client.callTool({ name: 'atlas.cloud.resources', arguments: { organizationId: 'other' } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('Unrecognized key');
      expect(executor).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('rejects calls when the key lacks the required scope', async () => {
    const executor = vi.fn(async () => ({ ok: true }));
    const { server, client } = await linkedPair(['cloud.resources.read'], executor);
    try {
      const result = await client.callTool({ name: 'atlas.cloud.observability', arguments: {} });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('insufficient_scope');
      expect(executor).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });
});
