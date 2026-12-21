export interface AiAdoptionScope {
  organizationId: string;
  pilotId: string;
}
export interface AiAdoptionObservation extends AiAdoptionScope {
  evidenceId: string;
  baselineMinutes: number;
  assistedMinutes: number;
  loadedHourlyCostCents: number;
  incrementalCostCents: number;
  qualityPassed: boolean;
}
export interface AiAdoptionProjection {
  observations: number;
  qualified: number;
  failedQuality: number;
  netMinutes: number;
  modeledLaborValueCents: number;
  incrementalCostCents: number;
  modeledNetValueCents: number;
  modeledRoiPercent: number | null;
}
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const boundedInt = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
/** Read-only projection of comparable, server-verified pilot observations.
 * The caller must authenticate, authorize the tenant, verify evidence and enforce
 * a consistent task/quality rubric. Never trust client observations directly.
 * Modeled labor value is not realized cash savings or causal proof of ROI.
 * No permissions, storage, billing, or credential issuance are granted here.
 */
export function projectAiAdoption(scope: AiAdoptionScope, observations: unknown): AiAdoptionProjection {
  if (!scope || !nonempty(scope.organizationId) || !nonempty(scope.pilotId) || !Array.isArray(observations) || observations.length > 10000) throw new Error('Invalid adoption scope');
  const seen = new Set<string>();
  let qualified = 0, netMinutes = 0, valueNumerator = 0, incrementalCostCents = 0;
  for (const o of observations) {
    if (!o || o.organizationId !== scope.organizationId || o.pilotId !== scope.pilotId || !nonempty(o.evidenceId) || seen.has(o.evidenceId) ||
      !boundedInt(o.baselineMinutes, 10080) || !boundedInt(o.assistedMinutes, 10080) ||
      !boundedInt(o.loadedHourlyCostCents, 1000000) || !boundedInt(o.incrementalCostCents, 100000000) || typeof o.qualityPassed !== 'boolean') throw new Error('Invalid adoption evidence');
    seen.add(o.evidenceId);
    incrementalCostCents += o.incrementalCostCents;
    if (!o.qualityPassed) continue;
    qualified++;
    const delta = o.baselineMinutes - o.assistedMinutes;
    netMinutes += delta;
    valueNumerator += delta * o.loadedHourlyCostCents;
  }
  const modeledLaborValueCents = Math.sign(valueNumerator) * Math.round(Math.abs(valueNumerator) / 60) || 0;
  const modeledNetValueCents = modeledLaborValueCents - incrementalCostCents;
  return { observations: observations.length, qualified, failedQuality: observations.length - qualified, netMinutes, modeledLaborValueCents, incrementalCostCents, modeledNetValueCents, modeledRoiPercent: incrementalCostCents ? modeledNetValueCents / incrementalCostCents * 100 : null };
}
