import type { TenantScope } from '../../../../packages/core/src/index';
import { getAgent } from '../../../../packages/agent-registry/src';
import type { AtlasActor } from '../../../../packages/governance/src';
import { createHash, timingSafeEqual } from 'node:crypto';

export type AtlasMcpSecretEnv = Partial<Record<
  | 'ATLAS_MCP_OPENAI_TOKEN'
  | 'ATLAS_MCP_OPENAI_WRITE_TOKEN'
  | 'ATLAS_MCP_GEMINI_TOKEN'
  | 'ATLAS_MCP_COPILOT_TOKEN'
  | 'ATLAS_MCP_COPILOT_WRITE_TOKEN',
  string
>>;

function bearer(header: string | undefined): string {
  if (!header?.startsWith('Bearer ')) throw new Error('Unauthorized ATLAS MCP client');
  const token = header.slice('Bearer '.length).trim();
  if (!token) throw new Error('Unauthorized ATLAS MCP client');
  return token;
}

// Constant-time token comparison (§3.2, P1). Both values are hashed first so the
// comparison runs in constant time even when the lengths differ; timingSafeEqual
// alone throws on unequal lengths, which would leak whether a token length matches.
function safeEqual(supplied: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const left = createHash('sha256').update(supplied).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

function fromRegisteredAgent(agentId: string, scope: TenantScope): AtlasActor {
  const agent = getAgent(agentId);
  return { actorId: agent.id, kind: 'agent', scope, permissions: [...agent.permissions] };
}

function readOnlyActor(actorId: string, scope: TenantScope): AtlasActor {
  return {
    actorId,
    kind: 'agent',
    scope,
    permissions: ['ai.task.read', 'ai.repo.read', 'ai.ci.read', 'ai.audit.read', 'ai.review.submit', 'ai.intelligence.providers', 'ai.videos.read']
  };
}

export function resolveHttpActor(
  authorization: string | undefined,
  scope: TenantScope,
  secrets: AtlasMcpSecretEnv
): AtlasActor {
  const token = bearer(authorization);

  if (safeEqual(token, secrets.ATLAS_MCP_GEMINI_TOKEN)) {
    return fromRegisteredAgent('atlas-gemini-analyst', scope);
  }
  if (safeEqual(token, secrets.ATLAS_MCP_OPENAI_TOKEN)) {
    return readOnlyActor('atlas-openai-reader', scope);
  }
  if (safeEqual(token, secrets.ATLAS_MCP_COPILOT_TOKEN)) {
    return readOnlyActor('atlas-copilot-reader', scope);
  }
  if (safeEqual(token, secrets.ATLAS_MCP_OPENAI_WRITE_TOKEN)) {
    return fromRegisteredAgent('atlas-openai-engineer', scope);
  }
  if (safeEqual(token, secrets.ATLAS_MCP_COPILOT_WRITE_TOKEN)) {
    return fromRegisteredAgent('atlas-copilot-engineer', scope);
  }

  throw new Error('Unauthorized ATLAS MCP client');
}
