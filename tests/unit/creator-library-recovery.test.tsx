// @vitest-environment jsdom
import { expect, it, vi, afterEach } from 'vitest';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { CreatorLibrary } from '../../apps/web/src/modules/creator/CreatorStudioPage';
import { clearAtlasSession } from '../../apps/web/src/lib/atlasSession';

vi.mock('../../apps/web/src/modules/experience/CreatorExperiencePage', () => ({}));
vi.mock('../../apps/web/src/modules/creator/director/DirectorWorkspace', () => ({}));
vi.mock('../../apps/web/src/modules/creator/image/ImageLabWorkspace', () => ({}));
vi.mock('../../apps/web/src/modules/creator/SunoLibraryPanel', () => ({}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it('restores only failed assets and clears the library on sign-out', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('atlas_access_token', 'synthetic');
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const api = new URL(url).searchParams.get('api');
    calls.push((init.method || 'GET') + ':' + api);
    if (api === 'productions') return Response.json({ok:true, productions:[{id:'p', title:'Test film'}]});
    if (calls.length === 2) return Response.json({}, {status:503});
    return Response.json({ok:true, assets:[{id:'a', media_type:'video', mime_type:'video/mp4'}]});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(CreatorLibrary))));
    expect(host.textContent).toContain('Retrying');
    expect(host.textContent).not.toContain('Test film');
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(calls).toEqual(['GET:productions','GET:assets','GET:assets']);
    expect(host.textContent).toContain('Test film');
    expect(host.textContent).toContain('video/mp4');
    await act(async () => clearAtlasSession());
    expect(host.textContent).not.toContain('Test film');
    expect(host.textContent).not.toContain('video/mp4');
    expect(host.querySelector('button')?.textContent).toBe('Reload library');
  } finally {
    await act(async () => root.unmount());
  }
});
