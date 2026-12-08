import { describe, expect, it, vi } from 'vitest';
import { enqueueKickoffRun } from '../../supabase/functions/_shared/atlas-kickoff.ts';

type FakeResponse = { r: { ok: boolean; status: number }; data: unknown };

function fakeRequest(result: FakeResponse, calls: Array<{ path: string; auth: string; init?: RequestInit }>) {
  return async (path: string, auth: string, init?: RequestInit) => {
    calls.push({ path, auth, init });
    return result;
  };
}

describe('enqueueKickoffRun', () => {
  it('inserts a pending run via PostgREST without needing an update grant', async () => {
    const calls: Array<{ path: string; auth: string; init?: RequestInit }> = [];
    const request = fakeRequest({ r: { ok: true, status: 201 }, data: [{ id: 'run-1' }] }, calls);
    const invokeWorker = vi.fn();

    const result = await enqueueKickoffRun({
      request,
      auth: 'Bearer user-jwt',
      orgId: 'org-1',
      projectId: 'proj-1',
      projectType: 'Build',
      userId: 'user-1',
      invokeWorker
    });

    expect(result.ok).toBe(true);
    expect(result.runId).toBe('run-1');
    expect(result.invoked).toBe(true);
    expect(invokeWorker).toHaveBeenCalledWith('run-1');
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/rest/v1/atlas_kickoff_runs');
    expect(calls[0].auth).toBe('Bearer user-jwt');
    expect(calls[0].init?.method).toBe('POST');
    const prefer = String((calls[0].init?.headers as Record<string, string>).prefer);
    expect(prefer).toBe('return=representation');
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body).toMatchObject({
      org_id: 'org-1',
      project_id: 'proj-1',
      project_type: 'build',
      status: 'pending',
      idempotency_key: 'kickoff:proj-1:build',
      created_by: 'user-1'
    });
  });

  it('returns the existing run when the insert conflicts on the idempotency key', async () => {
    const calls: Array<{ path: string; auth: string; init?: RequestInit }> = [];
    const request = async (path: string, auth: string, init?: RequestInit) => {
      calls.push({ path, auth, init });
      if (init?.method === 'POST') return { r: { ok: false, status: 409 }, data: { message: 'duplicate' } };
      return { r: { ok: true, status: 200 }, data: [{ id: 'run-existing' }] };
    };
    const invokeWorker = vi.fn();

    const result = await enqueueKickoffRun({
      request,
      auth: 'Bearer user-jwt',
      orgId: 'org-1',
      projectId: 'proj-1',
      userId: 'user-1',
      invokeWorker
    });

    expect(result.ok).toBe(true);
    expect(result.runId).toBe('run-existing');
    expect(result.invoked).toBe(true);
    expect(invokeWorker).toHaveBeenCalledWith('run-existing');
    expect(calls).toHaveLength(2);
    expect(calls[1].path).toContain('/rest/v1/atlas_kickoff_runs?select=id&idempotency_key=eq.kickoff%3Aproj-1%3Ageneral');
  });

  it('never throws and never invokes the worker when the insert fails', async () => {
    const calls: Array<{ path: string; auth: string; init?: RequestInit }> = [];
    const request = fakeRequest({ r: { ok: false, status: 403 }, data: { message: 'denied' } }, calls);
    const invokeWorker = vi.fn();

    const result = await enqueueKickoffRun({
      request,
      auth: 'Bearer user-jwt',
      orgId: 'org-1',
      projectId: 'proj-1',
      userId: 'user-1',
      invokeWorker
    });

    expect(result.ok).toBe(false);
    expect(result.runId).toBeNull();
    expect(result.invoked).toBe(false);
    expect(invokeWorker).not.toHaveBeenCalled();
  });

  it('never throws when the request itself throws', async () => {
    const request = async () => { throw new Error('network down'); };
    const result = await enqueueKickoffRun({
      request: request as never,
      auth: 'Bearer user-jwt',
      orgId: 'org-1',
      projectId: 'proj-1',
      userId: 'user-1'
    });
    expect(result.ok).toBe(false);
    expect(result.runId).toBeNull();
  });

  it('reports invoked false when the worker invoke throws synchronously', async () => {
    const calls: Array<{ path: string; auth: string; init?: RequestInit }> = [];
    const request = fakeRequest({ r: { ok: true, status: 201 }, data: [{ id: 'run-1' }] }, calls);

    const result = await enqueueKickoffRun({
      request,
      auth: 'Bearer user-jwt',
      orgId: 'org-1',
      projectId: 'proj-1',
      userId: 'user-1',
      invokeWorker: () => { throw new Error('worker unreachable'); }
    });

    expect(result.ok).toBe(true);
    expect(result.runId).toBe('run-1');
    expect(result.invoked).toBe(false);
  });

  it('accepts a single-object representation as well as an array', async () => {
    const calls: Array<{ path: string; auth: string; init?: RequestInit }> = [];
    const request = fakeRequest({ r: { ok: true, status: 200 }, data: { id: 'run-9' } }, calls);
    const result = await enqueueKickoffRun({
      request,
      auth: 'Bearer user-jwt',
      orgId: 'org-1',
      projectId: 'proj-1',
      userId: 'user-1'
    });
    expect(result.ok).toBe(true);
    expect(result.runId).toBe('run-9');
  });
});
