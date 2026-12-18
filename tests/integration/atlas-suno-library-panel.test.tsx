import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as api from '../../apps/web/src/lib/creatorApi';
import { SunoLibraryPanel } from '../../apps/web/src/modules/creator/SunoLibraryPanel';
afterEach(()=>vi.restoreAllMocks());
const clip='synthetic-clip';
it('does not contact provider until user chooses, then requires separate lyrics click',async()=>{
  const status=vi.spyOn(api,'getCreatorSunoStatus').mockResolvedValue({configured:true,clip_ids:[clip],generation_available:false});
  const audio=vi.spyOn(api,'getCreatorSunoAudio').mockResolvedValue({id:clip,status:'complete',title:'Demo synthetic',created_at:'2026-01-01',song_url:'https://suno.com/song/synthetic'});
  const align=vi.spyOn(api,'requestCreatorSunoAlignment').mockResolvedValue({audio_id:clip,status:'complete',words:[{word:'luz',start_s:0,end_s:1,success:true,p_align:.9}]});
  render(<SunoLibraryPanel/>);
  expect(status).not.toHaveBeenCalled();expect(audio).not.toHaveBeenCalled();expect(align).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Verificar conexión'}));
  fireEvent.click(await screen.findByRole('button',{name:'Consultar canción'}));
  expect(await screen.findByText('Demo synthetic · complete')).toBeInTheDocument();
  expect(screen.getByRole('link',{name:'Escuchar en Suno'})).toHaveAttribute('rel','noopener noreferrer');
  expect(align).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/Ver letras/}));
  expect(await screen.findByText('0.00 s – 1.00 s: luz')).toBeInTheDocument();
  expect(align).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button',{name:/Ver letras/})).toBeDisabled();
});
it('unconfigured never shows usage, clips, or generation controls',async()=>{
  vi.spyOn(api,'getCreatorSunoStatus').mockResolvedValue({configured:false,clip_ids:[],generation_available:false});
  render(<SunoLibraryPanel/>);fireEvent.click(screen.getByRole('button',{name:'Verificar conexión'}));
  expect(await screen.findByText(/Conector no configurado/)).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Consultar consumo'})).not.toBeInTheDocument();
});
it('reports real usage without substituting unknown counters',async()=>{
  vi.spyOn(api,'getCreatorSunoStatus').mockResolvedValue({configured:true,clip_ids:[],generation_available:false});
  vi.spyOn(api,'getCreatorSunoUsage').mockResolvedValue({plan_id:'test',features:[],metered_features:{},total_usage:{usage:{monthly:0},limits:{per_month:10,per_day:2}}});
  render(<SunoLibraryPanel/>);fireEvent.click(screen.getByRole('button',{name:'Verificar conexión'}));
  fireEvent.click(await screen.findByRole('button',{name:'Consultar consumo'}));
  expect(await screen.findByText('Mes: 0 / 10')).toBeInTheDocument();expect(screen.getByText('Día: No reportado / 2')).toBeInTheDocument();
});
