import type { AiPermission, AtlasActor } from '../../governance/src';
import { actorPolicyAllows, DEFAULT_ACTOR_POLICIES, type AtlasActorPolicy } from './actorPolicies';

export const toolIds = [
  'atlas.task.create', 'atlas.task.read', 'atlas.task.readiness', 'atlas.task.update', 'atlas.task.claim',
  'atlas.agent.delegate', 'atlas.agent.respond', 'atlas.repo.inspect', 'atlas.code.propose',
  'atlas.test.run', 'atlas.review.request', 'atlas.pr.create', 'atlas.ci.verify',
  'atlas.deploy.request', 'atlas.audit.read',
  'atlas.intelligence.ask', 'atlas.intelligence.council', 'atlas.intelligence.providers',
  'atlas.videos.list', 'atlas.videos.read', 'atlas.videos.assets',
  'atlas.videos.recordings', 'atlas.videos.providers', 'atlas.videos.preview'
] as const;

export type AtlasToolId = (typeof toolIds)[number];

export const toolPermission: Record<AtlasToolId, AiPermission> = {
  'atlas.task.create': 'ai.task.create',
  'atlas.task.read': 'ai.task.read',
  'atlas.task.readiness': 'ai.task.read',
  'atlas.task.update': 'ai.task.update',
  'atlas.task.claim': 'ai.task.update',
  'atlas.agent.delegate': 'ai.delegate',
  'atlas.agent.respond': 'ai.task.update',
  'atlas.repo.inspect': 'ai.repo.read',
  'atlas.code.propose': 'ai.code.write',
  'atlas.test.run': 'ai.test.execute',
  'atlas.review.request': 'ai.review.submit',
  'atlas.pr.create': 'ai.pr.create',
  'atlas.ci.verify': 'ai.ci.read',
  'atlas.deploy.request': 'ai.deploy.request',
  'atlas.audit.read': 'ai.audit.read',
  'atlas.intelligence.ask': 'ai.intelligence.use',
  'atlas.intelligence.council': 'ai.intelligence.use',
  'atlas.intelligence.providers': 'ai.intelligence.providers',
  'atlas.videos.list': 'ai.videos.read',
  'atlas.videos.read': 'ai.videos.read',
  'atlas.videos.assets': 'ai.videos.read',
  'atlas.videos.recordings': 'ai.videos.read',
  'atlas.videos.providers': 'ai.videos.read',
  'atlas.videos.preview': 'ai.videos.read'
};

export function visibleToolIds(actor: AtlasActor, policies: Record<string, AtlasActorPolicy> = DEFAULT_ACTOR_POLICIES): AtlasToolId[] {
  return toolIds.filter((toolId) => actor.permissions.includes(toolPermission[toolId]) && actorPolicyAllows(actor, toolId, policies));
}
