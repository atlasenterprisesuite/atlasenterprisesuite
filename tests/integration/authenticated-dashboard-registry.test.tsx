import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthenticatedDashboardRegistry } from '../../apps/web/src/modules/analytics/AuthenticatedDashboardRegistry';
import { resolveAtlasExtension } from '../../apps/web/src/extensions/resolveAtlasExtension';
import { resolveAtlasIdentityTarget } from '../../apps/web/src/identity/IdentityPage';
import { RequireAtlasIdentity } from '../../apps/web/src/identity/RequireAtlasIdentity';

const mock = vi.hoisted(() => ({
  token: 'synthetic-token',
  scope: '11111111-1111-4111-8111-111111111111',
  permission: true,
  permittedCalls: [] as string[]
}));
vi.mock('../../apps/web/src/lib/atlasSession', async importOriginal => {
  const actual = await importOriginal<typeof import('../../apps/web/src/lib/atlasSession')>();
  return {
    ...actual,
    getAtlasAccessToken: () => mock.token,
    getActiveAtlasOrganization: async () => ({ id: mock.scope, role: 'owner' }),
    getCachedAtlasShellOrganization: () => ({ id: mock.scope, role: 'owner', name: 'Synthetic Org', legalName: null, active: true }),
    atlasAuthorizedJson: async (path: string) => {
      mock.permittedCalls.push(path);
      if (path.endsWith('/rpc/has_identity_permission')) return mock.permission;
      return [{ org_id: mock.scope, source_key: 'commerce', module: 'commerce', source_kind: 'internal', source_state: 'contract_gated', verified_at: null, last_observed_at: null }];
    }
  };
});

afterEach(() => {
  mock.permission = true;
  mock.token = 'synthetic-token';
  mock.permittedCalls.length = 0;
  vi.restoreAllMocks();
});

function renderRegistry() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  return render(<MemoryRouter><AuthenticatedDashboardRegistry /></MemoryRouter>);
}

describe('authenticated dashboard registry', () => {
  it('uses the existing private dashboard route and identity return path', () => {
    expect(resolveAtlasExtension('/analytics/executive')?.type).toBe(RequireAtlasIdentity);
    expect(resolveAtlasIdentityTarget('/analytics/executive')).toBe('/analytics/executive');
  });
  it('only reads when asked and clears returned source records on identity change', async () => {
    renderRegistry();
    expect(mock.permittedCalls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh organization sources' }));
    await screen.findByText('Recorded status: contract gated');
    expect(screen.getByRole('link', { name: 'Open owning module →' })).toHaveAttribute('href', '/commerce');
    act(() => window.dispatchEvent(new Event('atlas-session-changed')));
    expect(screen.queryByText('Recorded status: contract gated')).not.toBeInTheDocument();
    expect(screen.getByText(/snapshot expired/)).toBeInTheDocument();
  });
  it('does not display source records when read permission is denied', async () => {
    mock.permission = false;
    renderRegistry();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh organization sources' }));
    await waitFor(() => expect(screen.getByText(/access denied/)).toBeInTheDocument());
    expect(mock.permittedCalls).toEqual(['/rest/v1/rpc/has_identity_permission']);
    expect(screen.queryByText('Recorded status: contract gated')).not.toBeInTheDocument();
  });
});
