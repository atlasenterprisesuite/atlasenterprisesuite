// Offline CRM company intelligence. No credentials, transport, customer records or writes.
export const companyIntelligenceScenarios = [
  { id: 'complete', label: 'Complete company profile' },
  { id: 'partial', label: 'Partial company profile' },
  { id: 'empty', label: 'No matching company' },
  { id: 'unavailable', label: 'Provider unavailable' },
  { id: 'malformed', label: 'Invalid provider response' }
] as const;

export type CompanyIntelligenceScenario = typeof companyIntelligenceScenarios[number]['id'];

type CompanyProfile = {
  domain: string;
  displayName: string;
  industry: string | null;
  employeeCount: number | null;
};

type SimulationEvidence = {
  source: 'synthetic-fixture';
  live: false;
  creditsConsumed: 0;
};

export type CompanyIntelligenceResult = SimulationEvidence & (
  | { status: 'match'; company: CompanyProfile }
  | { status: 'empty' | 'unavailable' | 'invalid-response' | 'blocked' }
);

const evidence: SimulationEvidence = { source: 'synthetic-fixture', live: false, creditsConsumed: 0 };

function normalizeFixture(payload: unknown): CompanyIntelligenceResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ...evidence, status: 'invalid-response' };
  }
  const record = payload as Record<string, unknown>;
  const domain = record.domain;
  const displayName = record.display_name;
  const industry = record.industry;
  const employeeCount = record.employee_count;
  if (typeof domain !== 'string' || !/^[a-z0-9-]+\.example\.test$/.test(domain) ||
      typeof displayName !== 'string' || !displayName.trim() ||
      (industry !== undefined && (typeof industry !== 'string' || !industry.trim())) ||
      (employeeCount !== undefined && (typeof employeeCount !== 'number' || !Number.isSafeInteger(employeeCount) || employeeCount < 0))) {
    return { ...evidence, status: 'invalid-response' };
  }
  // Explicit projection: never forward a full provider payload into CRM.
  return {
    ...evidence, status: 'match',
    company: {
      domain, displayName,
      industry: typeof industry === 'string' ? industry : null,
      employeeCount: typeof employeeCount === 'number' ? employeeCount : null
    }
  };
}

// A closed set of synthetic responses. Arbitrary names, domains and identifiers cannot enter this path.
export function simulateCompanyIntelligence(scenario: unknown): CompanyIntelligenceResult {
  switch (scenario) {
    case 'complete':
      return normalizeFixture({
        domain: 'northstar.example.test',
        display_name: 'Northstar Example Ltd.',
        industry: 'Manufacturing',
        employee_count: 120
      });
    case 'partial':
      return normalizeFixture({
        domain: 'harbor.example.test',
        display_name: 'Harbor Example Ltd.'
      });
    case 'empty':
      return { ...evidence, status: 'empty' };
    case 'unavailable':
      return { ...evidence, status: 'unavailable' };
    case 'malformed':
      return normalizeFixture({
        domain: 'invalid.example.test',
        display_name: 'Invalid Example Ltd.',
        employee_count: 'unknown'
      });
    default:
      return { ...evidence, status: 'blocked' };
  }
}
