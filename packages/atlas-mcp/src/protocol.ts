import type { AtlasActor } from '../../governance/src';
import { toolIds, visibleToolIds, type AtlasToolId } from './toolIds';
import { actorPolicyAllows, DEFAULT_ACTOR_POLICIES, type AtlasActorPolicy } from './actorPolicies';
import type { ToolExecutor } from './toolExecutor';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface AtlasMcpContext {
  actor: AtlasActor;
  executor?: ToolExecutor;
  actorPolicies?: Record<string, AtlasActorPolicy>;
}

const descriptions: Record<AtlasToolId, string> = {
  'atlas.task.create': 'Create a governed ATLAS collaboration task.',
  'atlas.task.read': 'Read one ATLAS task in the caller scope.',
  'atlas.task.readiness': 'Evaluate completion readiness for one ATLAS task using governed evidence gates.',
  'atlas.task.update': 'Move an ATLAS task through an allowed governed state transition.',
  'atlas.task.claim': 'Claim an ATLAS task when the claim workflow is enabled.',
  'atlas.agent.delegate': 'Delegate work to an authorized registered ATLAS agent.',
  'atlas.agent.respond': 'Record an agent response when the response workflow is enabled.',
  'atlas.repo.inspect': 'Inspect authorized repository content.',
  'atlas.code.propose': 'Propose code changes without bypassing repository governance.',
  'atlas.test.run': 'Run one fixed ATLAS verification command.',
  'atlas.review.request': 'Request governed review.',
  'atlas.pr.create': 'Create a governed pull request.',
  'atlas.ci.verify': 'Read verified ATLAS CI evidence.',
  'atlas.deploy.request': 'Create a deployment request; this never deploys by itself.',
  'atlas.audit.read': 'Read redacted audit events for one task.',
  'atlas.intelligence.ask': 'Ask the ATLAS megaorchestrator one question; it classifies the task, routes to the best provider and returns one answer.',
  'atlas.intelligence.council': 'Run at least two providers in parallel and return one synthesized answer with provenance; write actions always escalate here.',
  'atlas.intelligence.providers': 'List provider readiness, cost policy and the task routing table for this organization.',
  'atlas.videos.list': 'List Creator/Studio video productions for this organization, with optional status filter and pagination.',
  'atlas.videos.read': 'Read one video production with its generation jobs and assets.',
  'atlas.videos.assets': 'List video assets for this organization, optionally for one production.',
  'atlas.videos.recordings': 'List teleprompter recordings for this organization, with pagination.',
  'atlas.videos.providers': 'List video provider readiness (five external providers plus ATLAS Native) for this organization.',
  'atlas.videos.preview': 'Create a 900-second signed preview URL for one video asset or teleprompter recording; the preview is audited.'
};

function intelligenceSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      message: { type: 'string' },
      task: { type: 'string', enum: ['orchestration', 'long_code', 'finance', 'from_scratch_code', 'health', 'computer_use', 'legal'] },
      module: { type: 'string' },
      intent: { type: 'string', enum: ['fast', 'balanced', 'deep'] },
      capabilities_requested: { type: 'array', items: { type: 'string' } }
    },
    required: ['message'],
    additionalProperties: false
  };
}

function toolSchema(name: AtlasToolId): Record<string, unknown> {
  if (name === 'atlas.task.read' || name === 'atlas.task.readiness' || name === 'atlas.audit.read' || name === 'atlas.deploy.request') {
    return { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false };
  }
  if (name === 'atlas.test.run') {
    return { type: 'object', properties: { kind: { type: 'string', enum: ['unit', 'integration', 'typecheck', 'build'] } }, required: ['kind'], additionalProperties: false };
  }
  if (name === 'atlas.intelligence.ask' || name === 'atlas.intelligence.council') {
    return intelligenceSchema();
  }
  if (name === 'atlas.intelligence.providers') {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  if (name === 'atlas.videos.list') {
    return {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['draft', 'validating', 'blocked', 'ready', 'submitting', 'generating', 'completed', 'failed'] },
        production_id: { type: 'string' },
        limit: { type: 'number' },
        offset: { type: 'number' }
      },
      additionalProperties: false
    };
  }
  if (name === 'atlas.videos.read') {
    return { type: 'object', properties: { production_id: { type: 'string' } }, required: ['production_id'], additionalProperties: false };
  }
  if (name === 'atlas.videos.assets') {
    return { type: 'object', properties: { production_id: { type: 'string' } }, additionalProperties: false };
  }
  if (name === 'atlas.videos.recordings') {
    return { type: 'object', properties: { limit: { type: 'number' }, offset: { type: 'number' } }, additionalProperties: false };
  }
  if (name === 'atlas.videos.providers') {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  if (name === 'atlas.videos.preview') {
    return {
      type: 'object',
      properties: { asset_id: { type: 'string' }, recording_id: { type: 'string' } },
      additionalProperties: false
    };
  }
  return { type: 'object', additionalProperties: true };
}

function ok(id: JsonRpcRequest['id'], result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function error(id: JsonRpcRequest['id'], code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

export async function handleMcpRequest(request: JsonRpcRequest, context: AtlasMcpContext): Promise<Record<string, unknown> | null> {
  if (request.method === 'notifications/initialized') return null;
  if (request.method === 'initialize') {
    return ok(request.id, {
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'atlas-mcp', version: '0.1.0' }
    });
  }
  if (request.method === 'ping') return ok(request.id, {});
  if (request.method === 'tools/list') {
    const visible = visibleToolIds(context.actor, context.actorPolicies ?? DEFAULT_ACTOR_POLICIES);
    return ok(request.id, {
      tools: visible.map((name) => ({ name, description: descriptions[name], inputSchema: toolSchema(name) }))
    });
  }
  if (request.method === 'tools/call') {
    if (!context.executor) return error(request.id, -32000, 'ATLAS tool executor is not configured');
    const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
    if (typeof params.name !== 'string' || !toolIds.includes(params.name as AtlasToolId)) {
      return error(request.id, -32602, 'Unknown ATLAS tool');
    }
    if (!visibleToolIds(context.actor, context.actorPolicies ?? DEFAULT_ACTOR_POLICIES).includes(params.name as AtlasToolId)) {
      return error(request.id, -32001, 'ATLAS tool is not authorized for this actor');
    }
    try {
      const value = await context.executor.execute(params.name as AtlasToolId, params.arguments, context.actor);
      return ok(request.id, { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value });
    } catch (cause) {
      return error(request.id, -32002, cause instanceof Error ? cause.message : 'ATLAS tool execution failed');
    }
  }
  return error(request.id, -32601, `Method not found: ${request.method}`);
}
