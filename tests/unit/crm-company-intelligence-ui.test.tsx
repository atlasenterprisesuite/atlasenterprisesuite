import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CrmCompanyIntelligenceSimulation } from '../../apps/web/src/modules/business/crm/CrmCompanyIntelligenceSimulation';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CRM company intelligence offline simulation', () => {
  it('starts empty and requires an explicit run', () => {
    render(<CrmCompanyIntelligenceSimulation />);
    expect(screen.getByText('No simulated result yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear result' })).toBeDisabled();
    expect(screen.queryByText('Northstar Example Ltd.')).not.toBeInTheDocument();
  });

  it('renders a fictional profile without a network request', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    render(<CrmCompanyIntelligenceSimulation />);
    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    expect(screen.getByText('Northstar Example Ltd.')).toBeInTheDocument();
    expect(screen.getByText('Simulated result · 0 credits · offline')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('clears stale results when the scenario changes and shows unknown fields', () => {
    render(<CrmCompanyIntelligenceSimulation />);
    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    fireEvent.change(screen.getByLabelText('Simulation scenario'), { target: { value: 'partial' } });
    expect(screen.queryByText('Northstar Example Ltd.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    expect(screen.getAllByText('Not supplied')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Clear result' }));
    expect(screen.getByText('No simulated result yet.')).toBeInTheDocument();
  });

  it.each([
    ['empty', 'No matching company in this simulated response.'],
    ['unavailable', 'Simulated provider unavailable. No data was returned.'],
    ['malformed', 'Invalid simulated response rejected. No data was returned.']
  ])('shows the %s state without a profile', (scenario, message) => {
    render(<CrmCompanyIntelligenceSimulation />);
    fireEvent.change(screen.getByLabelText('Simulation scenario'), { target: { value: scenario } });
    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Company', { exact: true })).not.toBeInTheDocument();
  });
});
