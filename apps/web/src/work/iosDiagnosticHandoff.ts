/** Deliberately allowlist only aggregate evidence. No paths, URLs, credentials,
 * arbitrary strings, tenant/account identifiers or device identifiers are exported. */
type Route = { state: string; status: number | null };
type Evidence = { scope: string; routes: readonly Route[] };
type SharePort = { share?: (data: { title: string; text: string }) => Promise<void> };
export function buildIosDiagnosticHandoff(report: Evidence): string {
  if (report.scope !== 'essential' && report.scope !== 'full') throw new Error('invalid scope');
  if (!Array.isArray(report.routes) || report.routes.length > 1000) throw new Error('invalid routes');
  const counts = { passed: 0, attention: 0, incomplete: 0 };
  for (const route of report.routes) {
    if (!route || !['idle','checking','pass','fail','unavailable'].includes(route.state)) throw new Error('invalid state');
    if (route.status !== null && (!Number.isInteger(route.status) || route.status < 100 || route.status > 599)) throw new Error('invalid status');
    if (route.state === 'pass' && route.status === 200) counts.passed++;
    else if (['pass','fail','unavailable'].includes(route.state)) counts.attention++;
    else counts.incomplete++;
  }
  const outcome = counts.attention ? 'attention-required' : counts.incomplete || !report.routes.length ? 'incomplete' : 'passed';
  return ['ATLAS browser diagnostic summary', `Scope: ${report.scope}`, `Outcome: ${outcome}`, `Passed: ${counts.passed}`, `Attention required: ${counts.attention}`, `Incomplete: ${counts.incomplete}`, 'Production release verified: NO', 'Analyze this aggregate diagnostic summary. Do not infer root cause or release readiness without additional evidence.'].join('\n');
}
export async function shareIosDiagnostic(text: string, port: SharePort): Promise<'shared'|'cancelled'|'unavailable'|'failed'> {
  if (typeof port.share !== 'function') return 'unavailable';
  try { await port.share({ title: 'ATLAS diagnostic summary', text }); return 'shared'; }
  catch (error) { return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError' ? 'cancelled' : 'failed'; }
}
