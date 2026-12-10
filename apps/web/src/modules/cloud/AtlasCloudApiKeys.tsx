import { type FormEvent, useEffect, useState } from 'react';
import { CloudSubnav } from './AtlasCloudNextLevel';

const API_KEYS_URL =
  'https://ggmanzcgtlrvqfoccgsh.supabase.co/functions/v1/atlas-api-keys';

const READ_ONLY_SCOPES = [
  { scope: 'cloud.resources.read', label: 'Resources', hint: 'Projects and the service registry' },
  { scope: 'cloud.observability.read', label: 'Observability', hint: 'Summary and incidents' },
  { scope: 'cloud.project.read', label: 'Project detail', hint: 'One project with tasks and milestones' },
  { scope: 'cloud.domain.verify', label: 'Domain verification', hint: 'Public TXT DNS evidence' },
  { scope: 'videos.read', label: 'Videos', hint: 'Creator/Studio video inventory (read-only)' }
] as const;

type ApiKeyStatus = 'active' | 'revoked' | 'expired';

type ApiKeySummary = {
  id: string;
  org_id: string;
  key_prefix: string;
  key_last_four: string;
  scopes: string[];
  name: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
  status: ApiKeyStatus;
};

type CreatedApiKey = ApiKeySummary & { secret: string };

function sessionHeaders(json = false) {
  const token = localStorage.getItem('atlas_access_token') || '';
  const orgId = localStorage.getItem('atlas_org_id') || '';
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (orgId) headers['x-atlas-org-id'] = orgId;
  if (json) headers['content-type'] = 'application/json';
  return headers;
}

function defaultExpiryDate(): string {
  const date = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function formatDate(value: string | null): string {
  if (!value) return 'No expiry';
  return new Date(value).toLocaleDateString();
}

export function AtlasCloudApiKeys() {
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(READ_ONLY_SCOPES.map((entry) => entry.scope));
  const [expiry, setExpiry] = useState(defaultExpiryDate());
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmingRevoke, setConfirmingRevoke] = useState('');
  const [revoking, setRevoking] = useState(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API_KEYS_URL}/keys`, { headers: sessionHeaders(), cache: 'no-store' });
      const body = await response.json().catch(() => ({ error: 'invalid_response' }));
      if (!response.ok) throw new Error(String(body?.error || `request_failed_${response.status}`));
      setKeys(Array.isArray(body?.keys) ? (body.keys as ApiKeySummary[]) : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'key_list_failed');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function toggleScope(scope: string) {
    setScopes((current) =>
      current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]
    );
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (scopes.length === 0) {
      setError('Select at least one read-only scope.');
      return;
    }
    setCreating(true);
    setError('');
    setCreated(null);
    setCopied(false);
    try {
      const response = await fetch(`${API_KEYS_URL}/keys`, {
        method: 'POST',
        headers: sessionHeaders(true),
        cache: 'no-store',
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          expires_at: expiry ? new Date(`${expiry}T00:00:00.000Z`).toISOString() : null
        })
      });
      const body = await response.json().catch(() => ({ error: 'invalid_response' }));
      if (!response.ok) throw new Error(String(body?.error || `request_failed_${response.status}`));
      // The secret is shown exactly once, from component state only. It is
      // never written to localStorage, the URL, or the key list.
      setCreated(body.key as CreatedApiKey);
      setName('');
      setScopes(READ_ONLY_SCOPES.map((entry) => entry.scope));
      setExpiry(defaultExpiryDate());
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'key_create_failed');
    } finally {
      setCreating(false);
    }
  }

  async function copySecret() {
    if (!created) return;
    try {
      await navigator.clipboard?.writeText(created.secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function revoke(id: string) {
    if (confirmingRevoke !== id) {
      setConfirmingRevoke(id);
      return;
    }
    setConfirmingRevoke('');
    setRevoking(true);
    setError('');
    try {
      const response = await fetch(`${API_KEYS_URL}/keys/${id}/revoke`, {
        method: 'POST',
        headers: sessionHeaders(true),
        cache: 'no-store'
      });
      const body = await response.json().catch(() => ({ error: 'invalid_response' }));
      if (!response.ok) throw new Error(String(body?.error || `request_failed_${response.status}`));
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'key_revoke_failed');
    } finally {
      setRevoking(false);
    }
  }

  return (
    <section className="atlas-cloud-page atlas-cloud-control-page">
      <CloudSubnav />
      <header className="atlas-cloud-header">
        <p className="eyebrow">ATLAS Cloud · Developer</p>
        <h1>API Keys</h1>
        <p>
          Create read-only organization API keys for the ATLAS Cloud MCP server. Keys authorize
          exactly the scopes listed here — no write operation exists for them.
        </p>
      </header>

      <section className="atlas-cloud-kpi-grid">
        <article><span>Key format</span><strong>atk_live_…</strong></article>
        <article><span>Scopes</span><strong>Read-only</strong></article>
        <article><span>Default expiry</span><strong>90 days</strong></article>
        <article><span>Secret shown</span><strong>Once only</strong></article>
      </section>

      {created ? (
        <section className="atlas-cloud-toolbox" role="alert">
          <div className="atlas-cloud-section-heading">
            <div><p className="eyebrow">New key created</p><h2>Copy the secret now</h2></div>
          </div>
          <p>
            This is the only time the full secret is shown. Copy it into your MCP client now —
            it cannot be retrieved again. It is kept only in this screen, never saved in the
            browser.
          </p>
          <pre className="atlas-cloud-json-result">{created.secret}</pre>
          <div className="row">
            <button type="button" onClick={() => void copySecret()}>{copied ? 'Copied' : 'Copy secret'}</button>
            <button type="button" onClick={() => setCreated(null)}>I saved it — hide the secret</button>
          </div>
        </section>
      ) : null}

      <form className="atlas-cloud-toolbox atlas-form" onSubmit={create}>
        <div>
          <p className="eyebrow">New API key</p>
          <h2>Create a read-only key</h2>
          <p>
            The key belongs to the active organization and authorizes the ATLAS Cloud MCP
            read-only tools only. Revocation takes effect immediately.
          </p>
        </div>
        <label>
          <span>Key name</span>
          <input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="MCP read access"
            maxLength={160}
            autoComplete="off"
          />
        </label>
        <fieldset>
          <legend>Read-only scopes</legend>
          {READ_ONLY_SCOPES.map((entry) => (
            <label key={entry.scope}>
              <input
                type="checkbox"
                checked={scopes.includes(entry.scope)}
                onChange={() => toggleScope(entry.scope)}
              />
              <span>{entry.label} — {entry.hint}</span>
            </label>
          ))}
        </fieldset>
        <label>
          <span>Expires (optional — clear for no expiry)</span>
          <input
            type="date"
            value={expiry}
            onChange={(event) => setExpiry(event.target.value)}
          />
        </label>
        <button type="submit" disabled={creating}>{creating ? 'Creating…' : 'Create API key'}</button>
      </form>

      {error ? (
        <div className="atlas-cloud-state error" role="alert">
          <strong>API key request failed</strong><span>{error}</span>
        </div>
      ) : null}

      <section className="atlas-cloud-toolbox">
        <div className="atlas-cloud-section-heading">
          <div><p className="eyebrow">Organization keys</p><h2>Existing keys</h2></div>
          <button type="button" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
        {loading ? (
          <p role="status">Loading keys…</p>
        ) : keys.length === 0 ? (
          <p role="status">No API keys yet. Create the first read-only key above.</p>
        ) : (
          <div className="table">
            {keys.map((key) => (
              <article key={key.id} className="atlas-cloud-service-card">
                <div className="atlas-cloud-service-meta">
                  <span>{key.name}</span>
                  <span className={`atlas-cloud-truth-badge ${key.status === 'active' ? 'verified' : 'blocked'}`}>
                    {key.status}
                  </span>
                </div>
                <p><code>{key.key_prefix}…{key.key_last_four}</code></p>
                <p>Scopes: {key.scopes.join(', ')}</p>
                <p>Expires: {formatDate(key.expires_at)} · Last used: {key.last_used_at ? formatDate(key.last_used_at) : 'Never'}</p>
                <div className="atlas-cloud-service-footer">
                  <span>Created {formatDate(key.created_at)}</span>
                  {key.status === 'active' ? (
                    <button
                      type="button"
                      onClick={() => void revoke(key.id)}
                      disabled={revoking}
                    >
                      {confirmingRevoke === key.id ? 'Click again to confirm revoke' : 'Revoke'}
                    </button>
                  ) : null}
                  {confirmingRevoke === key.id ? (
                    <button type="button" onClick={() => setConfirmingRevoke('')}>Cancel</button>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <p className="atlas-cloud-truth-note">
        Secrets are never listed, logged, or stored in the browser. A revoked key is denied
        immediately. The MCP server exposes only the four read-only tools
        (atlas.cloud.resources, atlas.cloud.observability, atlas.cloud.project,
        atlas.cloud.domain_verify).
      </p>
    </section>
  );
}
