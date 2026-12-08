import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CloudSubnav } from './AtlasCloudNextLevel';

const ADMIN_URL =
  'https://ggmanzcgtlrvqfoccgsh.supabase.co/functions/v1/atlas-kickoff-admin';

type TemplateSet = {
  id: string;
  name: string;
  project_type: string;
  is_default: boolean;
  is_active: boolean;
  destination: string;
  version: number;
};

type KickoffTemplate = {
  id: string;
  storage_path: string | null;
  target_subfolder: string | null;
  target_name: string;
  sort_order: number;
};

type KickoffRun = {
  id: string;
  project_id: string;
  project_name: string;
  project_type: string;
  status: string;
  attempts: number;
  error: string | null;
  error_code: string | null;
  skipped_reason: string | null;
  created_at: string;
  finished_at: string | null;
};

type RunItem = {
  id: string;
  template_id: string;
  template_name: string | null;
  status: string;
  result_path: string | null;
  attempts: number;
  error: string | null;
  error_code: string | null;
};

function sessionHeaders(json = false) {
  const token = localStorage.getItem('atlas_access_token') || '';
  const orgId = localStorage.getItem('atlas_org_id') || '';
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (orgId) headers['x-atlas-org-id'] = orgId;
  if (json) headers['content-type'] = 'application/json';
  return headers;
}

async function adminRequest<T>(operation: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(ADMIN_URL, {
    method: 'POST',
    cache: 'no-store',
    headers: sessionHeaders(true),
    body: JSON.stringify({ operation, ...body })
  });
  const payload = await response.json().catch(() => ({ error: 'invalid_response' }));
  if (!response.ok || payload?.ok === false) {
    throw new Error(String(payload?.error || `request_failed_${response.status}`));
  }
  return payload as T;
}

function errorMessage(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

export function AtlasKickoffAutomation() {
  const [sets, setSets] = useState<TemplateSet[]>([]);
  const [selectedSetId, setSelectedSetId] = useState('');
  const [templates, setTemplates] = useState<KickoffTemplate[]>([]);
  const [runs, setRuns] = useState<KickoffRun[]>([]);
  const [selectedRun, setSelectedRun] = useState<{ run: KickoffRun; items: RunItem[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [setForm, setSetForm] = useState({ name: '', project_type: 'general' });
  const [templateForm, setTemplateForm] = useState({ storage_path: '', target_subfolder: '', target_name: '' });

  const loadSets = useCallback(async () => {
    const payload = await adminRequest<{ sets: TemplateSet[] }>('list_sets');
    setSets(payload.sets || []);
    return payload.sets || [];
  }, []);

  const loadRuns = useCallback(async () => {
    const payload = await adminRequest<{ runs: KickoffRun[] }>('list_runs', { limit: 20 });
    setRuns(payload.runs || []);
  }, []);

  const loadTemplates = useCallback(async (setId: string) => {
    const payload = await adminRequest<{ templates: KickoffTemplate[] }>('list_templates', { set_id: setId });
    setTemplates(payload.templates || []);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const loadedSets = await loadSets();
      await loadRuns();
      if (loadedSets.length && !selectedSetId) {
        const first = loadedSets[0];
        setSelectedSetId(first.id);
        await loadTemplates(first.id);
      } else if (selectedSetId) {
        await loadTemplates(selectedSetId);
      }
    } catch (reason) {
      setError(errorMessage(reason, 'kickoff_unavailable'));
    } finally {
      setLoading(false);
    }
  }, [loadSets, loadRuns, loadTemplates, selectedSetId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function selectSet(setId: string) {
    setSelectedSetId(setId);
    setTemplates([]);
    setError('');
    try {
      await loadTemplates(setId);
    } catch (reason) {
      setError(errorMessage(reason, 'templates_unavailable'));
    }
  }

  async function createSet(event: FormEvent) {
    event.preventDefault();
    setBusy('create-set');
    setError('');
    setNotice('');
    try {
      await adminRequest('create_set', { name: setForm.name, project_type: setForm.project_type });
      setSetForm({ name: '', project_type: 'general' });
      setNotice('Template set created.');
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, 'template_set_create_failed'));
    } finally {
      setBusy('');
    }
  }

  async function updateSet(setId: string, patch: Record<string, unknown>) {
    setBusy(`set-${setId}`);
    setError('');
    setNotice('');
    try {
      await adminRequest('update_set', { id: setId, ...patch });
      setNotice('Template set updated.');
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, 'template_set_update_failed'));
    } finally {
      setBusy('');
    }
  }

  async function createTemplate(event: FormEvent) {
    event.preventDefault();
    if (!selectedSetId) return;
    setBusy('create-template');
    setError('');
    setNotice('');
    try {
      await adminRequest('create_template', {
        set_id: selectedSetId,
        storage_path: templateForm.storage_path,
        target_subfolder: templateForm.target_subfolder || undefined,
        target_name: templateForm.target_name
      });
      setTemplateForm({ storage_path: '', target_subfolder: '', target_name: '' });
      setNotice('Template added to the set.');
      await loadTemplates(selectedSetId);
    } catch (reason) {
      setError(errorMessage(reason, 'template_create_failed'));
    } finally {
      setBusy('');
    }
  }

  async function deleteTemplate(templateId: string) {
    setBusy(`template-${templateId}`);
    setError('');
    try {
      await adminRequest('delete_template', { id: templateId });
      await loadTemplates(selectedSetId);
    } catch (reason) {
      setError(errorMessage(reason, 'template_delete_failed'));
    } finally {
      setBusy('');
    }
  }

  async function openRun(runId: string) {
    setBusy(`run-${runId}`);
    setError('');
    try {
      const payload = await adminRequest<{ run: KickoffRun; items: RunItem[] }>('get_run', { run_id: runId });
      setSelectedRun({ run: payload.run, items: payload.items || [] });
    } catch (reason) {
      setError(errorMessage(reason, 'run_unavailable'));
    } finally {
      setBusy('');
    }
  }

  async function retryRun(runId: string) {
    setBusy(`retry-${runId}`);
    setError('');
    setNotice('');
    try {
      const payload = await adminRequest<{ reset_items: number; invoked: boolean }>('retry_run', { run_id: runId });
      setNotice(
        `Run re-queued (${payload.reset_items} failed item${payload.reset_items === 1 ? '' : 's'}).` +
          (payload.invoked ? ' The worker was invoked immediately.' : ' The sweeper picks it up within a minute.')
      );
      await loadRuns();
      await openRun(runId);
    } catch (reason) {
      setError(errorMessage(reason, 'run_retry_failed'));
    } finally {
      setBusy('');
    }
  }

  const selectedSet = sets.find((s) => s.id === selectedSetId) || null;

  return (
    <section className="atlas-cloud-page atlas-cloud-control-page">
      <CloudSubnav />
      <header className="atlas-cloud-header">
        <p className="eyebrow">ATLAS Cloud · Automation</p>
        <h1>Project Kick-off Automation</h1>
        <p>
          When a project is created, its default template set is copied into the project folder
          in ATLAS Storage within two minutes. Destination: ATLAS Storage. Google Drive arrives
          in phase 2.
        </p>
      </header>

      {error ? (
        <div className="atlas-cloud-state error" role="alert">
          <strong>Kick-off operation blocked</strong>
          <span>{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div className="atlas-cloud-state success" role="status">
          <strong>Done</strong>
          <span>{notice}</span>
        </div>
      ) : null}

      {loading ? (
        <div className="atlas-cloud-empty" role="status">
          <strong>Loading kick-off state…</strong>
        </div>
      ) : (
        <>
          <section className="atlas-cloud-resource-layout">
            <article className="atlas-cloud-toolbox">
              <div>
                <p className="eyebrow">Template sets</p>
                <h2>Organization template sets</h2>
                <p>One default set per project type. New projects copy the default set for their type.</p>
              </div>

              {sets.length ? (
                <div className="atlas-cloud-project-list">
                  {sets.map((set) => (
                    <button key={set.id} type="button" onClick={() => void selectSet(set.id)}>
                      <span>
                        <strong>{set.name}</strong>
                        <small>
                          {set.project_type} · {set.destination} · v{set.version}
                          {set.is_default ? ' · default' : ''}
                          {!set.is_active ? ' · inactive' : ''}
                        </small>
                      </span>
                      <span>{selectedSetId === set.id ? 'Selected' : 'Open →'}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="atlas-cloud-empty" role="status">
                  <strong>No template sets yet.</strong>
                  <span>Create the first set below. Without a default set, kick-off runs finish as skipped.</span>
                </div>
              )}

              <form className="atlas-cloud-project-form" onSubmit={createSet}>
                <label>
                  <span>Set name</span>
                  <input
                    value={setForm.name}
                    onChange={(event) => setSetForm({ ...setForm, name: event.target.value })}
                    placeholder="e.g. Construction kick-off"
                    required
                  />
                </label>
                <label>
                  <span>Project type</span>
                  <input
                    value={setForm.project_type}
                    onChange={(event) => setSetForm({ ...setForm, project_type: event.target.value })}
                    placeholder="general"
                  />
                </label>
                <button type="submit" disabled={busy === 'create-set'}>
                  {busy === 'create-set' ? 'Creating…' : 'Create template set'}
                </button>
              </form>
            </article>

            <article className="atlas-cloud-toolbox">
              <div>
                <p className="eyebrow">Templates</p>
                <h2>{selectedSet ? `Templates in “${selectedSet.name}”` : 'Templates'}</h2>
                <p>
                  Templates live in the private kick-off bucket under
                  {' <org_id>/templates/…'}. Target names support {'{project_name}'} and {'{date}'}.
                </p>
              </div>

              {selectedSet ? (
                <>
                  <div className="atlas-cloud-action-row">
                    <button
                      type="button"
                      disabled={busy === `set-${selectedSet.id}` || selectedSet.is_default}
                      onClick={() => void updateSet(selectedSet.id, { is_default: true })}
                    >
                      Make default
                    </button>
                    <button
                      type="button"
                      disabled={busy === `set-${selectedSet.id}`}
                      onClick={() => void updateSet(selectedSet.id, { is_active: !selectedSet.is_active })}
                    >
                      {selectedSet.is_active ? 'Deactivate set' : 'Activate set'}
                    </button>
                  </div>

                  {templates.length ? (
                    <div className="atlas-cloud-project-list">
                      {templates.map((template) => (
                        <div key={template.id} className="atlas-cloud-project-list">
                          <span>
                            <strong>{template.target_name}</strong>
                            <small>
                              {template.storage_path}
                              {template.target_subfolder ? ` → ${template.target_subfolder}/` : ''}
                            </small>
                          </span>
                          <button
                            type="button"
                            disabled={busy === `template-${template.id}`}
                            onClick={() => void deleteTemplate(template.id)}
                          >
                            Delete
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="atlas-cloud-empty" role="status">
                      <strong>No templates in this set.</strong>
                      <span>Add the first template below.</span>
                    </div>
                  )}

                  <form className="atlas-cloud-project-form" onSubmit={createTemplate}>
                    <label>
                      <span>Storage path</span>
                      <input
                        value={templateForm.storage_path}
                        onChange={(event) => setTemplateForm({ ...templateForm, storage_path: event.target.value })}
                        placeholder="<org_id>/templates/brief.pdf"
                        required
                      />
                    </label>
                    <label>
                      <span>Target subfolder (optional)</span>
                      <input
                        value={templateForm.target_subfolder}
                        onChange={(event) => setTemplateForm({ ...templateForm, target_subfolder: event.target.value })}
                        placeholder="Contratos"
                      />
                    </label>
                    <label>
                      <span>Target name</span>
                      <input
                        value={templateForm.target_name}
                        onChange={(event) => setTemplateForm({ ...templateForm, target_name: event.target.value })}
                        placeholder="{project_name} — Brief {date}.pdf"
                        required
                      />
                    </label>
                    <button type="submit" disabled={busy === 'create-template'}>
                      {busy === 'create-template' ? 'Adding…' : 'Add template'}
                    </button>
                  </form>
                </>
              ) : (
                <div className="atlas-cloud-empty" role="status">
                  <strong>Select a template set to manage its templates.</strong>
                </div>
              )}
            </article>
          </section>

          <section className="atlas-cloud-resource-layout">
            <article className="atlas-cloud-toolbox">
              <div>
                <p className="eyebrow">Runs</p>
                <h2>Recent kick-off runs</h2>
                <p>The worker copies up to 25 templates per set. A run that fails can be retried; only its failed items are copied again.</p>
              </div>

              {runs.length ? (
                <div className="atlas-cloud-project-list">
                  {runs.map((run) => (
                    <button key={run.id} type="button" onClick={() => void openRun(run.id)}>
                      <span>
                        <strong>{run.project_name || run.project_id}</strong>
                        <small>
                          {run.status}
                          {run.skipped_reason ? ` · skipped: ${run.skipped_reason}` : ''}
                          {run.error_code ? ` · ${run.error_code}` : ''}
                          {' · '}
                          {new Date(run.created_at).toLocaleString()}
                        </small>
                      </span>
                      <span>{selectedRun?.run.id === run.id ? 'Selected' : 'Open →'}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="atlas-cloud-empty" role="status">
                  <strong>No kick-off runs yet.</strong>
                  <span>Create a project with a default template set to see its run here.</span>
                </div>
              )}
            </article>

            <article className="atlas-cloud-toolbox">
              <div>
                <p className="eyebrow">Run detail</p>
                <h2>{selectedRun ? `${selectedRun.run.project_name || selectedRun.run.project_id}` : 'Run detail'}</h2>
              </div>

              {selectedRun ? (
                <>
                  <div className="atlas-cloud-kpi-grid">
                    <article>
                      <span>Status</span>
                      <strong>{selectedRun.run.status}</strong>
                    </article>
                    <article>
                      <span>Attempts</span>
                      <strong>{selectedRun.run.attempts}</strong>
                    </article>
                    <article>
                      <span>Items</span>
                      <strong>{selectedRun.items.length}</strong>
                    </article>
                    <article>
                      <span>Finished</span>
                      <strong>{selectedRun.run.finished_at ? new Date(selectedRun.run.finished_at).toLocaleTimeString() : '—'}</strong>
                    </article>
                  </div>

                  {selectedRun.run.error ? (
                    <div className="atlas-cloud-state error" role="alert">
                      <strong>Run failed</strong>
                      <span>{selectedRun.run.error}</span>
                    </div>
                  ) : null}

                  {selectedRun.items.length ? (
                    <div className="atlas-cloud-project-list">
                      {selectedRun.items.map((item) => (
                        <span key={item.id}>
                          <strong>{item.template_name || item.template_id}</strong>
                          <small>
                            {item.status}
                            {item.result_path ? ` · ${item.result_path}` : ''}
                            {item.error_code ? ` · ${item.error_code}` : ''}
                          </small>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="atlas-cloud-empty" role="status">
                      <strong>No items in this run.</strong>
                    </div>
                  )}

                  {selectedRun.run.status === 'failed' ? (
                    <div className="atlas-cloud-action-row">
                      <button
                        type="button"
                        disabled={busy === `retry-${selectedRun.run.id}`}
                        onClick={() => void retryRun(selectedRun.run.id)}
                      >
                        {busy === `retry-${selectedRun.run.id}` ? 'Retrying…' : 'Retry failed items'}
                      </button>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="atlas-cloud-empty" role="status">
                  <strong>Select a run to inspect its items.</strong>
                </div>
              )}
            </article>
          </section>
        </>
      )}

      <p>
        <Link className="atlas-cloud-back" to="/cloud">← Back to Atlas Cloud Console</Link>
      </p>
    </section>
  );
}
