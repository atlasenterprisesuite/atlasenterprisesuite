import { describe, expect, it } from 'vitest';
import { projectAiAdoption } from '../../packages/learning/aiAdoptionRoi';
const scope = { organizationId: 'org-a', pilotId: 'pilot-1' };
const sample = { ...scope, evidenceId: 'e1', baselineMinutes: 60, assistedMinutes: 40, loadedHourlyCostCents: 3000, incrementalCostCents: 500, qualityPassed: true };
describe('Academy AI adoption evidence projection', () => {
  it('calculates observed time, modeled value and net value', () => expect(projectAiAdoption(scope, [sample])).toEqual({ observations: 1, qualified: 1, failedQuality: 0, netMinutes: 20, modeledLaborValueCents: 1000, incrementalCostCents: 500, modeledNetValueCents: 500, modeledRoiPercent: 100 }));
  it('rejects foreign tenant and pilot', () => { for (const key of ['organizationId','pilotId']) expect(() => projectAiAdoption(scope, [{ ...sample, [key]: 'other' }])).toThrow(); });
  it('rejects duplicated evidence', () => expect(() => projectAiAdoption(scope, [sample, sample])).toThrow());
  it('rejects malformed or negative numbers', () => { for (const v of [-1, Infinity, NaN, '60', 1.5]) expect(() => projectAiAdoption(scope, [{ ...sample, baselineMinutes: v }])).toThrow(); });
  it('rejects forged quality strings', () => expect(() => projectAiAdoption(scope, [{ ...sample, qualityPassed: 'true' }])).toThrow());
  it('retains cost and excludes value for failed quality', () => expect(projectAiAdoption(scope, [{ ...sample, qualityPassed: false }])).toMatchObject({ qualified: 0, failedQuality: 1, netMinutes: 0, modeledLaborValueCents: 0, incrementalCostCents: 500, modeledRoiPercent: -100 }));
  it('preserves losses from slower work', () => expect(projectAiAdoption(scope, [{ ...sample, assistedMinutes: 80 }])).toMatchObject({ netMinutes: -20, modeledLaborValueCents: -1000, modeledNetValueCents: -1500 }));
  it('does not invent ROI for zero cost or empty input', () => { expect(projectAiAdoption(scope, [{ ...sample, incrementalCostCents: 0 }]).modeledRoiPercent).toBeNull(); expect(projectAiAdoption(scope, []).modeledRoiPercent).toBeNull(); });
  it('rejects missing scope and missing identifiers', () => { expect(() => projectAiAdoption({ ...scope, pilotId: '' }, [])).toThrow(); expect(() => projectAiAdoption(scope, [{ ...sample, evidenceId: '' }])).toThrow(); });
  it('rejects unsafe numeric magnitudes', () => expect(() => projectAiAdoption(scope, [{ ...sample, baselineMinutes: Number.MAX_SAFE_INTEGER }])).toThrow());
});
