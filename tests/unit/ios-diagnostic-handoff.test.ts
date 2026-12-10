import { describe, expect, it, vi } from 'vitest';
import { buildIosDiagnosticHandoff, shareIosDiagnostic } from '../../apps/web/src/work/iosDiagnosticHandoff';

const report = (routes: Array<{ state: string; status: number | null }>, extra = {}) => ({ scope: 'essential', routes, ...extra });
const route = (state: string, status: number | null, extra = {}) => ({ state, status, ...extra });

describe('iOS diagnostic handoff', () => {
  it('never certifies production', () => {
    const summary = buildIosDiagnosticHandoff(report([route('pass', 200)]));
    expect(summary).toContain('Outcome: passed');
    expect(summary).toContain('Production release verified: NO');
  });
  it('treats empty evidence as incomplete', () => expect(buildIosDiagnosticHandoff(report([]))).toContain('Outcome: incomplete'));
  it('treats pending evidence as incomplete', () => expect(buildIosDiagnosticHandoff(report([route('checking', null)]))).toContain('Outcome: incomplete'));
  it('fails closed on contradictory passing evidence', () => expect(buildIosDiagnosticHandoff(report([route('pass', 403)]))).toContain('Outcome: attention-required'));
  it('prioritizes failure over pending evidence', () => expect(buildIosDiagnosticHandoff(report([route('checking', null), route('unavailable', null)]))).toContain('Outcome: attention-required'));
  it('counts aggregate results', () => expect(buildIosDiagnosticHandoff(report([route('pass', 200), route('fail', 500), route('idle', null)]))).toContain('Passed: 1\nAttention required: 1\nIncomplete: 1'));
  it('excludes route and account data', () => {
    const summary = buildIosDiagnosticHandoff(report([route('pass', 200, { path: '/private?secret=abc', error: 'PRIVATE' })], { tenant: 'PRIVATE', nextAction: 'PRIVATE', productionVerified: true }));
    expect(summary).not.toMatch(/private|secret|true/i);
  });
  it('rejects invalid scope', () => expect(() => buildIosDiagnosticHandoff({ ...report([]), scope: 'secret' })).toThrow());
  it('rejects invalid state', () => expect(() => buildIosDiagnosticHandoff(report([route('secret', 200)]))).toThrow());
  it('rejects invalid status', () => expect(() => buildIosDiagnosticHandoff(report([route('pass', 999)]))).toThrow());
  it('rejects oversized evidence', () => expect(() => buildIosDiagnosticHandoff(report(Array(1001).fill(route('pass', 200))))).toThrow());
  it('reports unsupported sharing', async () => expect(await shareIosDiagnostic('safe', {})).toBe('unavailable'));
  it('passes exact summary only on explicit sharing', async () => {
    const share = vi.fn(async (_data: { title: string; text: string }) => {});
    expect(await shareIosDiagnostic('safe', { share })).toBe('shared');
    expect(share).toHaveBeenCalledOnce();
    expect(share).toHaveBeenCalledWith({ title: 'ATLAS diagnostic summary', text: 'safe' });
  });
  it('does not report cancellation as success', async () => expect(await shareIosDiagnostic('safe', { share: async () => { throw new DOMException('Cancelled', 'AbortError'); } })).toBe('cancelled'));
  it('does not report errors as success', async () => expect(await shareIosDiagnostic('safe', { share: async () => { throw new Error('private'); } })).toBe('failed'));
});
