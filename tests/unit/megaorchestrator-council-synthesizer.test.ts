import { describe, expect, it } from 'vitest';
import { synthesizeCouncil } from '../../supabase/functions/atlas-copilot/council-synthesizer.mjs';

const contribution = (provider: string, text: string, model = `${provider}-model`) => ({ provider, model, text });

describe('Megaorchestrator council synthesizer', () => {
  it('extracts agreements shared by two providers, with provenance', () => {
    const result = synthesizeCouncil({
      contributions: [
        contribution('openai', 'El presupuesto trimestral es de 120000 dolares.\nRecomiendo aprobar el gasto.'),
        contribution('gemini', 'El presupuesto trimestral es de 120000 dolares.\nRecomiendo revisar el gasto.'),
      ],
    });
    expect(result.agreements.length).toBe(1);
    expect(result.agreements[0].providers).toEqual(expect.arrayContaining(['openai', 'gemini']));
    expect(result.text).toContain('Acuerdos');
    expect(result.text).toContain('120000');
  });

  it('keeps both positions visible and never claims a decision', () => {
    const result = synthesizeCouncil({
      contributions: [contribution('openai', 'yes'), contribution('gemini', 'no')],
    });
    expect(result.text).toMatch(/yes/);
    expect(result.text).toMatch(/no/);
    expect((result as Record<string, unknown>).decision).toBeUndefined();
    expect(result.unresolved.length).toBeGreaterThan(0);
    expect(result.unresolved[0].reason).toBe('no_common_ground');
  });

  it('flags contrast-marked statements as disagreements', () => {
    const result = synthesizeCouncil({
      contributions: [
        contribution('openai', 'El plan es viable.'),
        contribution('gemini', 'Sin embargo, el plan tiene un riesgo de liquidez.'),
      ],
    });
    expect(result.disagreements.length).toBe(1);
    expect(result.disagreements[0].provider).toBe('gemini');
    expect(result.text).toContain('Desacuerdos');
  });

  it('marks unresolved parts explicitly instead of inventing a consensus', () => {
    const result = synthesizeCouncil({
      contributions: [
        contribution('openai', 'Aprueba la compra del equipo.'),
        contribution('gemini', 'Rechaza la compra del equipo.'),
      ],
    });
    expect(result.text).toContain('Sin resolver');
    expect((result as Record<string, unknown>).decision).toBeUndefined();
  });

  it('fails when a single contributor is passed', () => {
    expect(() => synthesizeCouncil({ contributions: [contribution('openai', 'Solo yo.')] })).toThrowError(
      /council_single_contributor/,
    );
  });

  it('fails on an empty contribution list', () => {
    expect(() => synthesizeCouncil({ contributions: [] })).toThrowError(/council_single_contributor/);
  });

  it('never invents text: every statement in the synthesis comes from a contribution', () => {
    const result = synthesizeCouncil({
      contributions: [
        contribution('openai', 'El ingreso fue de 5000 dolares.'),
        contribution('anthropic', 'El ingreso fue de 5000 dolares. El gasto fue de 3000 dolares.'),
      ],
    });
    expect(result.text).not.toContain('6000');
    expect(result.text).toContain('5000');
    expect(result.text).toContain('3000');
  });

  it('includes participant contributions with provenance, labeled as participants', () => {
    const result = synthesizeCouncil({
      contributions: [
        contribution('openai', 'El módulo necesita pruebas.'),
        contribution('anthropic', 'El módulo necesita pruebas.'),
        { provider: 'atlas-copilot-engineer', model: 'copilot', text: 'Propongo añadir pruebas unitarias.', kind: 'participant' },
      ],
    });
    expect(result.text).toContain('Copilot Engineer');
    expect(result.provenance.some((item: { provider: string }) => item.provider === 'atlas-copilot-engineer')).toBe(true);
  });
});
