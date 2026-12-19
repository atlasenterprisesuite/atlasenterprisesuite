import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AtlasKickoffAutomation } from '../../apps/web/src/modules/cloud/AtlasKickoffAutomation';

function mockFetch(handler: (body: Record<string, unknown>) => unknown) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    const payload = handler(body);
    if (payload instanceof Error) throw payload;
    return { ok: true, json: async () => payload };
  });
}

describe('ATLAS kick-off automation UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('renders real empty states and the phase-1 Storage destination', async () => {
    vi.stubGlobal('fetch', mockFetch((body) => {
      if (body.operation === 'list_sets') return { ok: true, sets: [] };
      if (body.operation === 'list_runs') return { ok: true, runs: [] };
      return { ok: true };
    }));

    render(
      <MemoryRouter initialEntries={['/cloud/kickoff']}>
        <AtlasKickoffAutomation />
      </MemoryRouter>
    );

    expect(await screen.findByText('No template sets yet.')).toBeInTheDocument();
    expect(await screen.findByText('No kick-off runs yet.')).toBeInTheDocument();
    expect(screen.getByText(/Destination: ATLAS Storage/)).toBeInTheDocument();
    expect(screen.getByText(/Google Drive arrives in phase 2/)).toBeInTheDocument();
    expect(screen.getByText('Create template set')).toBeInTheDocument();
  });

  it('shows a blocked state instead of fake data when the admin function fails', async () => {
    vi.stubGlobal('fetch', mockFetch(() => new Error('network down')));

    render(
      <MemoryRouter initialEntries={['/cloud/kickoff']}>
        <AtlasKickoffAutomation />
      </MemoryRouter>
    );

    expect(await screen.findByText('Kick-off operation blocked')).toBeInTheDocument();
    expect(screen.getByText('network down')).toBeInTheDocument();
  });
});
