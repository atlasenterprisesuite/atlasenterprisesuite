import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ATLAS_SESSION_EVENT, atlasAuthorizedJson, getActiveAtlasOrganization, getAtlasAccessToken, getCachedAtlasShellOrganization } from '../../lib/atlasSession';
import { loadMissionControl, type MissionSnapshot } from './missionControlProjection';
import './missionControl.css';

const dependencies = {
  session: getAtlasAccessToken,
  scope: async () => {
    const organization = await getActiveAtlasOrganization();
    const cached = getCachedAtlasShellOrganization();
    return { organizationId: organization.id, active: cached?.id === organization.id && cached.active === true };
  },
  authorizedJson: (path: string, init: RequestInit) => atlasAuthorizedJson<unknown>(path, init)
};

const windows = ['Tasks', 'Evidence', 'Knowledge'] as const;
type Panel = typeof windows[number];

export function MissionControl() {
  const [workflow, setWorkflow] = useState('');
  const [snapshot, setSnapshot] = useState<MissionSnapshot | null>(null);
  const [status, setStatus] = useState('Enter an authorized workflow ID to read its recorded state.');
  const [panel, setPanel] = useState<Panel>('Tasks');
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState('');
  const request = useRef<AbortController | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function discard(message: string) {
    request.current?.abort();
    request.current = null;
    clearTimeout(expiry.current);
    setSnapshot(null);
    setStatus(message);
    setFilter('');
  }

  useEffect(() => {
    const invalidate = () => discard('Session or organization changed. Refresh to revalidate.');
    const visibility = () => { if (document.visibilityState !== 'visible') invalidate(); };
    window.addEventListener(ATLAS_SESSION_EVENT, invalidate);
    window.addEventListener('storage', invalidate);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener(ATLAS_SESSION_EVENT, invalidate);
      window.removeEventListener('storage', invalidate);
      document.removeEventListener('visibilitychange', visibility);
      request.current?.abort();
      clearTimeout(expiry.current);
    };
  }, []);

  async function refresh() {
    discard('Checking identity, scope and permissions…');
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await loadMissionControl(dependencies, workflow.trim(), controller.signal);
      if (controller.signal.aborted || request.current !== controller || document.visibilityState !== 'visible') return;
      setSnapshot(result);
      setStatus('Recorded state read at ' + new Date(result.loadedAt).toLocaleString() + '.');
      expiry.current = setTimeout(() => discard('Snapshot expired. Refresh to revalidate.'), 60_000);
    } catch {
      if (!controller.signal.aborted && request.current === controller) discard('Access denied, data invalid or source unavailable. No data displayed.');
    }
  }

  const modules = [...new Set(snapshot?.tasks.map(task => task.module) ?? [])];
  return (
    <section className="mc777" aria-labelledby="mission-control-heading">
      <header className="mc777-header">
        <div><h2 id="mission-control-heading">Mission Control 777</h2><p>Authorized operations · read only</p></div>
        <Link to="/assistant">AURA workspace</Link>
      </header>
      <form className="mc777-controls" onSubmit={event => { event.preventDefault(); void refresh(); }}>
        <label htmlFor="mc777-workflow">Workflow ID</label>
        <input id="mc777-workflow" value={workflow} required autoComplete="off" maxLength={36} onChange={event => { discard('Workflow changed. Refresh to revalidate.'); setWorkflow(event.target.value); }} />
        <button type="submit">Refresh</button>
      </form>
      <p role="status" aria-live="polite">{status}</p>
      <div className="mc777-map" aria-label="Operational module map">
        <div className="mc777-core"><strong>AURA 777</strong><span>Coordination layer · runtime not verified</span></div>
        <div className="mc777-nodes">
          {modules.map(module => <button type="button" key={module} aria-pressed={filter === module} onClick={() => { setFilter(filter === module ? '' : module); setPanel('Tasks'); }}>
            <strong>{module}</strong><span>{snapshot?.tasks.filter(task => task.module === module).length} recorded tasks</span>
          </button>)}
        </div>
        {!modules.length && <p>No authorized task modules displayed.</p>}
      </div>
      <nav className="mc777-tabs" aria-label="Mission Control windows">
        {windows.map(name => <button type="button" key={name} aria-pressed={panel === name} onClick={() => setPanel(name)}>{name}</button>)}
        <button type="button" aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Compact' : 'Expand'}</button>
      </nav>
      <div className={expanded ? 'mc777-window mc777-expanded' : 'mc777-window'} aria-label={panel + ' window'}>
        <h3>{panel}</h3>
        {panel === 'Tasks' && (snapshot ? <>
          <p>Workflow state: <strong>{snapshot.workflowStatus}</strong></p>
          {filter && <button type="button" onClick={() => setFilter('')}>Clear module filter</button>}
          <ul>{snapshot.tasks.filter(task => !filter || task.module === filter).map(task => <li key={task.id}><strong>{task.title}</strong><span>{task.module} · {task.status}</span></li>)}</ul>
          {!snapshot.tasks.length && <p>No tasks returned.</p>}
        </> : <p>No authorized snapshot.</p>)}
        {panel === 'Evidence' && <>
          <p>Evidence Bridge records are not independent CI certification. No live run or exact-SHA claim is inferred.</p>
          {snapshot?.evidence.length ? <ul>{snapshot.evidence.map(item => <li key={item.id}><strong>{item.kind}</strong><span>{item.recordedVerified ? 'Recorded as verified' : 'Recorded as unverified'} · {new Date(item.createdAt).toLocaleString()}</span></li>)}</ul> : <p>No evidence returned.</p>}
        </>}
        {panel === 'Knowledge' && (snapshot?.memory ? <dl><dt>Authorized memory records</dt><dd>{snapshot.memory.total}</dd><dt>Approved records</dt><dd>{snapshot.memory.approved}</dd></dl> : <p>Knowledge Atlas statistics unavailable.</p>)}
      </div>
      <p className="mc777-note">No commands, approvals, provider calls, task starts or external actions are available from this panel.</p>
    </section>
  );
}
