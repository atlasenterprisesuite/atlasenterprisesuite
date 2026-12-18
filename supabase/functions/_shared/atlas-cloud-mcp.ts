// ATLAS Cloud MCP — pure tool definitions + executor (no imports).
// Transport is the official @modelcontextprotocol/sdk (see
// atlas-cloud-mcp-server.ts). Only the 4 read-only tools exist here:
// cloud-project-create and every write operation are excluded by design —
// there is no tool name a caller can use to reach them (tool_not_found).
//
// The SDK's strict zod schemas strip nothing silently at this layer: any
// argument outside the tool's declared properties (including injected
// `organizationId`, `org_id` or `__proto__`) is rejected with
// forbidden_argument before execution. The organization always comes from
// the API-key record resolved by the caller, never from tool arguments.

export const CLOUD_MCP_PROTOCOL_VERSION = '2025-11-25';
export const CLOUD_MCP_SERVER_INFO = { name: 'atlas-cloud-mcp', version: '0.1.0' };

export class CloudMcpError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
function fail(code: string, status = 400): CloudMcpError {
  return new CloudMcpError(code, status);
}

export interface CloudMcpToolDefinition {
  name: string;
  description: string;
  requiredScope: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
  annotations: { readOnlyHint: true };
}

export const CLOUD_MCP_TOOLS: CloudMcpToolDefinition[] = [
  {
    name: 'atlas.cloud.resources',
    description: 'List organization projects and registered ATLAS services (read-only).',
    requiredScope: 'cloud.resources.read',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'atlas.cloud.observability',
    description: 'Read the native ATLAS observability summary (read-only).',
    requiredScope: 'cloud.observability.read',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'atlas.cloud.project',
    description: 'Read one organization project with tasks and milestones (read-only).',
    requiredScope: 'cloud.project.read',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', format: 'uuid', description: 'Project UUID' } },
      required: ['projectId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'atlas.cloud.domain_verify',
    description: 'Verify public TXT DNS evidence for a hostname without provider mutation (read-only).',
    requiredScope: 'cloud.domain.verify',
    inputSchema: {
      type: 'object',
      properties: {
        hostname: { type: 'string', description: 'Hostname to verify' },
        expected: { type: 'string', description: 'Expected TXT record value' }
      },
      required: ['hostname', 'expected'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  }
];

export function getCloudMcpTool(name: string): CloudMcpToolDefinition | undefined {
  return CLOUD_MCP_TOOLS.find((tool) => tool.name === name);
}

const FORBIDDEN_ARGUMENTS = new Set([
  '__proto__',
  'organizationId',
  'organization_id',
  'org_id',
  'tenantId',
  'tenant_id',
  'authorization',
  'token'
]);

function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function validateCloudMcpArgs(name: string, args: unknown): void {
  const tool = getCloudMcpTool(name);
  if (!tool) throw fail('tool_not_found', 404);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('invalid_arguments', 400);
  const allowed = new Set(Object.keys(tool.inputSchema.properties));
  for (const key of Object.keys(args as Record<string, unknown>)) {
    if (FORBIDDEN_ARGUMENTS.has(key) || !allowed.has(key)) throw fail('forbidden_argument', 403);
  }
  const record = args as Record<string, unknown>;
  if (name === 'atlas.cloud.project') {
    if (typeof record.projectId !== 'string' || !record.projectId) throw fail('invalid_arguments', 400);
    if (!isUuid(record.projectId)) throw fail('invalid_project_id', 400);
  }
  if (name === 'atlas.cloud.domain_verify') {
    if (typeof record.hostname !== 'string' || !record.hostname.trim() || record.hostname.length > 253) {
      throw fail('invalid_arguments', 400);
    }
    if (typeof record.expected !== 'string' || !record.expected.trim() || record.expected.length > 2048) {
      throw fail('invalid_arguments', 400);
    }
  }
}

export type CloudMcpExecutor = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export async function executeCloudMcpTool(input: {
  name: string;
  args: unknown;
  scopes: string[];
  execute: CloudMcpExecutor;
}): Promise<unknown> {
  const tool = getCloudMcpTool(input.name);
  if (!tool) throw fail('tool_not_found', 404);
  if (!Array.isArray(input.scopes) || !input.scopes.includes(tool.requiredScope)) {
    throw fail('insufficient_scope', 403);
  }
  validateCloudMcpArgs(input.name, input.args);
  return input.execute(input.name, input.args as Record<string, unknown>);
}
