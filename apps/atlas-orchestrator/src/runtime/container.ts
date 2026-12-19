import { AtlasOrchestrator, InMemoryPersistence, type AtlasRuntimePersistence, type ProviderAdapter } from '../../../../packages/ai-core/src';
import { ToolExecutor, type AtlasMcpOperations, type AtlasPolicyDenial } from '../../../../packages/atlas-mcp/src';

export function createAtlasRuntime(options: {
  persistence?: AtlasRuntimePersistence;
  providers?: ProviderAdapter[];
  operations?: AtlasMcpOperations;
  onPolicyDenial?: (denial: AtlasPolicyDenial) => void | Promise<void>;
} = {}) {
  const persistence = options.persistence ?? new InMemoryPersistence();
  const orchestrator = new AtlasOrchestrator({ persistence, providers: options.providers ?? [] });
  const executor = new ToolExecutor({ orchestrator, persistence, operations: options.operations, onPolicyDenial: options.onPolicyDenial });
  return { persistence, orchestrator, executor };
}
