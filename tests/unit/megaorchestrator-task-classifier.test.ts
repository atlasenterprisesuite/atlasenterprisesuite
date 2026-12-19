import { describe, expect, it } from 'vitest';
import { classifyTask } from '../../supabase/functions/atlas-copilot/task-classifier.mjs';

describe('Megaorchestrator deterministic task classifier', () => {
  it('classifies finance work in Spanish and English', () => {
    expect(classifyTask({ message: 'Prepara el presupuesto del trimestre y revisa las facturas pendientes.' }).task).toBe('finance');
    expect(classifyTask({ message: 'Review the payroll and the quarterly budget.' }).task).toBe('finance');
  });

  it('classifies health, legal and computer-use tasks', () => {
    expect(classifyTask({ message: 'Analiza los síntomas del paciente y el tratamiento.' }).task).toBe('health');
    expect(classifyTask({ message: 'Revisa este contrato y sus cláusulas de cumplimiento.' }).task).toBe('legal');
    expect(classifyTask({ message: 'La cámara de Device OS no responde en la pantalla.' }).task).toBe('computer_use');
  });

  it('classifies long refactors and from-scratch modules', () => {
    expect(classifyTask({ message: 'Haz un refactor grande del código legacy y una migración completa.' }).task).toBe('long_code');
    expect(classifyTask({ message: 'Crea un nuevo módulo desde cero para inventario.' }).task).toBe('from_scratch_code');
  });

  it('defaults to orchestration with low confidence when nothing matches', () => {
    const result = classifyTask({ message: 'Hola, ¿qué tal?' });
    expect(result.task).toBe('orchestration');
    expect(result.confidence).toBe('low');
  });

  it('never decides alone on writes: it escalates to council', () => {
    const result = classifyTask({ message: 'Crea un nuevo módulo de nómina y despliega el cambio.' });
    expect(result.write_action).toBe(true);
    expect(result.escalate_to_council).toBe(true);
    expect(result.task).toBe('from_scratch_code');
  });

  it('escalates explicit comparison requests to council', () => {
    const result = classifyTask({ message: 'Compara las dos opciones y dame una segunda opinión.' });
    expect(result.escalate_to_council).toBe(true);
  });

  it('does not escalate plain read-only questions', () => {
    const result = classifyTask({ message: 'Resume el presupuesto del trimestre.' });
    expect(result.write_action).toBe(false);
    expect(result.escalate_to_council).toBe(false);
    expect(result.task).toBe('finance');
  });

  it('returns the matched signals for auditability', () => {
    const result = classifyTask({ message: 'Revisa el contrato y la factura.' });
    expect(result.signals.length).toBeGreaterThan(0);
    expect(result.confidence).not.toBe('low');
  });
});
