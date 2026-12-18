import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ATLAS_SESSION_EVENT,
  atlasAuthorizedJson,
  getActiveAtlasOrganization,
  getAtlasAccessToken,
  getCachedAtlasShellOrganization
} from '../../lib/atlasSession';
import { loadDashboardRegistry, type DashboardRegistrySnapshot } from './dashboardRegistry';
import { ANALYTICS_SOURCES } from '../../../../../packages/analytics/src/index';

const MAX_DISPLAY_MS = 60_000;

type State =
  | { kind: 'idle' | 'loading' | 'unavailable' | 'stale' }
  | { kind: 'ready'; snapshot: DashboardRegistrySnapshot };

const dependencies = {
  getSession: getAtlasAccessToken,
  getScope: async () => {
    const organization = await getActiveAtlasOrganization();
    const shell = getCachedAtlasShellOrganization();
    return { organizationId: organization.id, active: shell?.id === organization.id && shell.active === true };
  },
  authorizedJson: (path: string, init: RequestInit) => atlasAuthorizedJson<unknown>(path, init)
};

export function AuthenticatedDashboardRegistry() {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const request = useRef<AbortController | null>(null);
  const expiration = useRef<number | undefined>(undefined);

  function clearSnapshot(kind: 'idle' | 'stale') {
    request.current?.abort();
    request.current = null;
    window.clearTimeout(expiration.current);
    expiration.current = undefined;
    setState({ kind });
  }

  useEffect(() => {
    const invalidate = () => clearSnapshot('stale');
    const onVisibility = () => { if (document.visibilityState !== 'visible') invalidate(); };
    window.addEventListener(ATLAS_SESSION_EVENT, invalidate);
    window.addEventListener('storage', invalidate);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener(ATLAS_SESSION_EVENT, invalidate);
      window.removeEventListener('storage', invalidate);
      document.removeEventListener('visibilitychange', onVisibility);
      request.current?.abort();
      request.current = null;
      window.clearTimeout(expiration.current);
    };
  }, []);

  async function refresh() {
    clearSnapshot('idle');
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: 'loading' });
    try {
      const snapshot = await loadDashboardRegistry(dependencies, controller.signal);
      if (request.current !== controller || controller.signal.aborted || document.visibilityState !== 'visible') return;
      setState({ kind: 'ready', snapshot });
      expiration.current = window.setTimeout(() => clearSnapshot('stale'), MAX_DISPLAY_MS);
    } catch {
      if (request.current === controller && !controller.signal.aborted) setState({ kind: 'unavailable' });
    }
  }

  const snapshot = state.kind === 'ready' ? state.snapshot : null;
  return (
    <section className="analytics-section" aria-labelledby="authenticated-dashboard-heading">
      <div className="analytics-section-heading">
        <p className="eyebrow">ATLAS OS · Organization dashboard</p>
        <h2 id="authenticated-dashboard-heading">Authenticated source registry</h2>
        <p>Read the current organization’s registered analytics sources through ATLAS Identity and the existing analytics.read permission. A registered or verified record is not a live connectivity test.</p>
      </div>
      <div className="analytics-card">
        <div className="toolbar">
          <button type="button" disabled={state.kind === 'loading'} onClick={() => void refresh()}>
            {state.kind === 'loading' ? 'Checking access…' : 'Refresh organization sources'}
          </button>
          <Link to="/assistant">Open ATLAS Assistant →</Link>
          <Link to="/suite">Open module directory →</Link>
        </div>
        <div role="status" aria-live="polite">
          {state.kind === 'idle' && <p>No organization data requested. Refresh to verify access.</p>}
          {state.kind === 'loading' && <p>Checking identity, organization and read permission.</p>}
          {state.kind === 'unavailable' && <p>Registry unavailable or access denied. No values are displayed.</p>}
          {state.kind === 'stale' && <p>Session changed or the snapshot expired. Refresh to revalidate access.</p>}
          {snapshot && <p>{snapshot.sources.length} registered sources returned · {new Date(snapshot.loadedAt).toLocaleString()}</p>}
        </div>
      </div>
      {snapshot && (snapshot.sources.length === 0 ? (
        <p className="analytics-empty">No registered sources were returned for this authorized organization. No sample data is substituted.</p>
      ) : (
        <div className="analytics-grid">
          {snapshot.sources.map((source) => {
            const catalog = ANALYTICS_SOURCES.find(item => item.id === source.key);
            return (
              <article className="analytics-card" key={source.key}>
                <div className="analytics-card-topline"><span>{source.module}</span><span>{source.kind}</span></div>
                <h3>{catalog?.name ?? source.key}</h3>
                <p>Recorded status: {source.state.replaceAll('_', ' ')}</p>
                <dl className="analytics-definition">
                  <div><dt>Registry verification</dt><dd>{source.verifiedAt ? new Date(source.verifiedAt).toLocaleString() : 'Not recorded'}</dd></div>
                  <div><dt>Last observation</dt><dd>{source.lastObservedAt ? new Date(source.lastObservedAt).toLocaleString() : 'Not recorded'}</dd></div>
                </dl>
                {catalog && <Link to={catalog.route}>Open owning module →</Link>}
              </article>
            );
          })}
        </div>
      ))}
      <p className="analytics-truth">Business KPIs require independently verified observation lineage, quality and measurement definitions. Registry records alone never become financial or operational totals.</p>
    </section>
  );
}
