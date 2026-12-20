// Per-actor policies for the MCP hub (Addendum B.2.2 — OpenShell pattern, replicated
// with ATLAS pieces, not adopted as a runtime).
//
// The hub registry gains an explicit allowlist per actor: a tool is callable only
// when it is in the actor's policy AND the actor holds the tool's permission.
// Deny-by-default applies to the five actors the hub can authenticate
// (resolveHttpActor only ever produces those five ids). Actors without a policy
// entry fall back to the permission check alone, preserving the previous behavior
// for synthetic/test actors; that fallback is explicit, not a hole in the hub path.
import type { AtlasActor } from '../../governance/src';
import type { AtlasToolId } from './toolIds';

export interface AtlasActorPolicy {
  tools: readonly AtlasToolId[];
}

const readTools: readonly AtlasToolId[] = ['atlas.task.read', 'atlas.task.readiness', 'atlas.repo.inspect', 'atlas.ci.verify', 'atlas.audit.read', 'atlas.review.request'];
const intelligenceRead: readonly AtlasToolId[] = ['atlas.intelligence.providers'];
const intelligenceFull: readonly AtlasToolId[] = ['atlas.intelligence.ask', 'atlas.intelligence.council', 'atlas.intelligence.providers'];
const videosRead: readonly AtlasToolId[] = ['atlas.videos.list', 'atlas.videos.read', 'atlas.videos.assets', 'atlas.videos.recordings', 'atlas.videos.providers', 'atlas.videos.preview'];
const writeTools: readonly AtlasToolId[] = ['atlas.code.propose', 'atlas.test.run', 'atlas.pr.create'];

export const DEFAULT_ACTOR_POLICIES: Record<string, AtlasActorPolicy> = {
  'atlas-gemini-analyst': { tools: [...readTools, ...intelligenceFull, ...videosRead] },
  'atlas-openai-reader': { tools: [...readTools, ...intelligenceRead, ...videosRead] },
  'atlas-copilot-reader': { tools: [...readTools, ...intelligenceRead, ...videosRead] },
  'atlas-openai-engineer': { tools: [...readTools, ...writeTools, ...intelligenceFull, ...videosRead] },
  'atlas-copilot-engineer': { tools: [...readTools, ...writeTools, ...intelligenceFull, ...videosRead] },
};

export function actorPolicyFor(actorId: string, policies: Record<string, AtlasActorPolicy> = DEFAULT_ACTOR_POLICIES): AtlasActorPolicy | null {
  return policies[actorId] || null;
}

export function actorPolicyAllows(
  actor: AtlasActor,
  toolId: AtlasToolId,
  policies: Record<string, AtlasActorPolicy> = DEFAULT_ACTOR_POLICIES,
): boolean {
  const policy = actorPolicyFor(actor.actorId, policies);
  if (!policy) return true;
  return policy.tools.includes(toolId);
}
