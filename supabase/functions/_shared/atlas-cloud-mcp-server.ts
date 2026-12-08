// ATLAS Cloud MCP server factory — official @modelcontextprotocol/sdk.
//
// Deno resolves the `npm:` specifiers natively; Vitest resolves the same
// specifiers through the `npm:` alias in vitest.config.ts. The factory only
// wires transport to the pure executor in atlas-cloud-mcp.ts: tool names,
// schemas, scopes and validation live there, so the SDK layer cannot widen
// what the pure layer allows. Strict zod objects produce closed input
// schemas (additionalProperties: false) and reject unknown keys with -32602;
// the executor additionally rejects injected keys (forbidden_argument).
import { McpServer } from 'npm:@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'npm:zod';
import { CLOUD_MCP_TOOLS, executeCloudMcpTool, type CloudMcpExecutor } from './atlas-cloud-mcp.ts';

export interface AtlasCloudMcpServerDeps {
  scopes: string[];
  execute: CloudMcpExecutor;
}

const TOOL_SCHEMAS: Record<string, ReturnType<typeof z.strictObject>> = {
  'atlas.cloud.resources': z.strictObject({}),
  'atlas.cloud.observability': z.strictObject({}),
  'atlas.cloud.project': z.strictObject({ projectId: z.string() }),
  'atlas.cloud.domain_verify': z.strictObject({ hostname: z.string(), expected: z.string() })
};

export function createAtlasCloudMcpServer(deps: AtlasCloudMcpServerDeps): McpServer {
  const server = new McpServer({ name: 'atlas-cloud-mcp', version: '0.1.0' });
  for (const tool of CLOUD_MCP_TOOLS) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: TOOL_SCHEMAS[tool.name],
      annotations: { readOnlyHint: true }
    }, async (args) => {
      const result = await executeCloudMcpTool({
        name: tool.name,
        args: (args ?? {}) as Record<string, unknown>,
        scopes: deps.scopes,
        execute: deps.execute
      });
      const content = JSON.stringify(result);
      return {
        content: [{ type: 'text', text: content }],
        structuredContent: (result ?? {}) as Record<string, unknown>
      };
    });
  }
  return server;
}
