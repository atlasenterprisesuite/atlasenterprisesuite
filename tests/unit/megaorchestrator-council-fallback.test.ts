import { describe, expect, it } from 'vitest';
import { createCouncilOrchestrator } from '../../supabase/functions/atlas-copilot/council-orchestrator.mjs';
import { synthesizeCouncil } from '../../supabase/functions/atlas-copilot/council-synthesizer.mjs';

function adapter(id: string, options: { text?: string; failCode?: string } = {}) {
  return {
    execute: async () => {
      if (options.failCode) throw Object.assign(new Error(options.failCode), { code: options.failCode, status: 502 });
      return { provider: id, model: `${id}-model`, text: options.text ?? `${id} reply`, usage: {}, provenance: [], tool_calls: [] };
    },
  };
}

const context = { organization_id: 'org-1', user_id: 'user-1' };
const base = { context, route: { profile: 'balanced', capabilities: ['generation'] }, instructions: 'ATLAS', input: [] };

describe('Megaorchestrator council fallback chain', () => {
  it('replaces a failed provider with the next compatible one and records fallback_used', async () => {
    const registry = new Map([
      ['openai', adapter('openai', { text: 'A' })],
      ['gemini', adapter('gemini', { failCode: 'provider_unavailable' })],
      ['anthropic', adapter('anthropic', { text: 'C' })],
    ]);
    const council = createCouncilOrchestrator({ registry });
    const result = await council.execute({
      ...base,
      providerIds: ['openai', 'gemini'],
      fallbackProviderIds: ['anthropic'],
    });
    expect(result.contributions.map((item: { provider: string }) => item.provider)).toEqual(['openai', 'anthropic']);
    expect(result.fallback_used).toBe(true);
    expect(result.fallback_attempts).toEqual(
      expect.arrayContaining([expect.objectContaining({ provider: 'anthropic', outcome: 'completed' })]),
    );
  });

  it('fails closed when every fallback also fails', async () => {
    const registry = new Map([
      ['openai', adapter('openai', { text: 'A' })],
      ['gemini', adapter('gemini', { failCode: 'provider_unavailable' })],
      ['anthropic', adapter('anthropic', { failCode: 'provider_rate_limited' })],
    ]);
    const council = createCouncilOrchestrator({ registry });
    await expect(
      council.execute({ ...base, providerIds: ['openai', 'gemini'], fallbackProviderIds: ['anthropic'] }),
    ).rejects.toMatchObject({ code: 'provider_unavailable' });
  });

  it('does not mark fallback_used when the first two providers succeed', async () => {
    const registry = new Map([
      ['openai', adapter('openai', { text: 'A' })],
      ['gemini', adapter('gemini', { text: 'B' })],
    ]);
    const council = createCouncilOrchestrator({ registry });
    const result = await council.execute({ ...base, providerIds: ['openai', 'gemini'], fallbackProviderIds: [] });
    expect(result.fallback_used).toBe(false);
    expect(result.fallback_attempts).toEqual([]);
  });

  it('synthesizes the council output when a synthesizer is configured', async () => {
    const registry = new Map([
      ['openai', adapter('openai', { text: 'El ingreso fue de 5000 dolares.' })],
      ['gemini', adapter('gemini', { text: 'El ingreso fue de 5000 dolares.' })],
    ]);
    const council = createCouncilOrchestrator({ registry, synthesizer: synthesizeCouncil });
    const result = await council.execute({ ...base, providerIds: ['openai', 'gemini'] });
    expect(result.text).toContain('Acuerdos');
    expect(result.synthesis).toBeDefined();
    expect(result.synthesis.agreements.length).toBe(1);
    expect((result as Record<string, unknown>).decision).toBeUndefined();
  });

  it('keeps the legacy concatenation when no synthesizer is configured', async () => {
    const registry = new Map([
      ['openai', adapter('openai', { text: 'A' })],
      ['gemini', adapter('gemini', { text: 'B' })],
    ]);
    const council = createCouncilOrchestrator({ registry });
    const result = await council.execute({ ...base, providerIds: ['openai', 'gemini'] });
    expect(result.text).toContain('OpenAI');
    expect(result.text).toContain('Gemini');
    expect(result.synthesis).toBeNull();
  });

  it('includes a Copilot participant contribution without letting it replace the two-provider minimum', async () => {
    const registry = new Map([['openai', adapter('openai', { text: 'A' })]]);
    const council = createCouncilOrchestrator({
      registry,
      participants: {
        'atlas-copilot-engineer': async () => ({ text: 'Copilot code proposal.' }),
      },
    });
    await expect(council.execute({ ...base, providerIds: ['openai'] })).rejects.toMatchObject({
      code: 'capability_unavailable',
    });
  });

  it('adds the Copilot participant as a third contribution, labeled with provenance', async () => {
    const registry = new Map([
      ['openai', adapter('openai', { text: 'A' })],
      ['gemini', adapter('gemini', { text: 'B' })],
    ]);
    const council = createCouncilOrchestrator({
      registry,
      synthesizer: synthesizeCouncil,
      participants: {
        'atlas-copilot-engineer': async () => ({ text: 'Copilot code proposal.' }),
      },
    });
    const result = await council.execute({ ...base, providerIds: ['openai', 'gemini'] });
    expect(result.contributions.map((item: { provider: string }) => item.provider)).toContain('atlas-copilot-engineer');
    expect(result.participants_included).toContain('atlas-copilot-engineer');
    expect(result.text).toContain('Copilot Engineer');
  });
});
