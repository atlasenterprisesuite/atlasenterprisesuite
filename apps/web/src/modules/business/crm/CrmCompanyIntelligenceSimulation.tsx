import { useState } from 'react';
import {
  companyIntelligenceScenarios,
  simulateCompanyIntelligence,
  type CompanyIntelligenceResult
} from '../../../../../../packages/core/src/crm-company-intelligence';

const messages = {
  empty: 'No matching company in this simulated response.',
  unavailable: 'Simulated provider unavailable. No data was returned.',
  'invalid-response': 'Invalid simulated response rejected. No data was returned.',
  blocked: 'Unsupported scenario blocked. No data was returned.'
} as const;

export function CrmCompanyIntelligenceSimulation() {
  const [scenario, setScenario] = useState('complete');
  const [result, setResult] = useState<CompanyIntelligenceResult | null>(null);

  return (
    <section className="crm-company-intelligence page-stack" aria-labelledby="crm-company-intelligence-heading">
      <h2 id="crm-company-intelligence-heading">Company intelligence — offline simulation</h2>
      <div className="page-stack">
        <p>Nyne is not connected. These fictional company profiles are separate from live CRM records. No provider requests, account changes or credits are used.</p>
        <form className="crm-search" onSubmit={(event) => {
          event.preventDefault();
          setResult(simulateCompanyIntelligence(scenario));
        }}>
          <label>
            Simulation scenario
            <select value={scenario} onChange={(event) => {
              setScenario(event.target.value);
              setResult(null);
            }}>
              {companyIntelligenceScenarios.map(({ id, label }) => (
                <option value={id} key={id}>{label}</option>
              ))}
            </select>
          </label>
          <button type="submit">Run simulation</button>
          <button type="button" onClick={() => setResult(null)} disabled={!result}>Clear result</button>
        </form>
        <div aria-live="polite" aria-atomic="true">
          {result ? (
            <div className="crm-banner neutral">
              <strong>Simulated result · 0 credits · offline</strong>
              {result.status === 'match' ? (
                <dl>
                  <dt>Company</dt><dd>{result.company.displayName}</dd>
                  <dt>Domain</dt><dd>{result.company.domain}</dd>
                  <dt>Industry</dt><dd>{result.company.industry ?? 'Not supplied'}</dd>
                  <dt>Employees</dt><dd>{result.company.employeeCount ?? 'Not supplied'}</dd>
                </dl>
              ) : <span>{messages[result.status]}</span>}
            </div>
          ) : <p>No simulated result yet.</p>}
        </div>
      </div>
    </section>
  );
}
