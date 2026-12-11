import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Bgw530WirelessPanel } from '../../apps/web/src/modules/device-os/Bgw530WirelessPanel';

afterEach(cleanup);

describe('ATLAS Wireless BGW530 user workflow', () => {
  it('offers the explicit local configuration path without credentials or fake connection state', () => {
    render(<Bgw530WirelessPanel />);
    expect(screen.getByRole('heading',{name:/BGW530-900 — ATLAS-WIRELESS/})).toBeTruthy();
    const link=screen.getByRole('link',{name:/Abrir configuración local del router/});
    expect(link.getAttribute('href')).toBe('http://192.168.1.254');
    expect(screen.getByText(/no cambia el proveedor, el firmware/)).toBeTruthy();
    expect(screen.queryByText(/Observación del usuario/)).toBeNull();
  });
  it('interprets a documented error only after explicit user observation', () => {
    render(<Bgw530WirelessPanel />);
    fireEvent.change(screen.getByLabelText('Luces ámbar intermitentes simultáneamente'), {target:{value:'4'}});
    fireEvent.click(screen.getByRole('button',{name:'Interpretar indicadores'}));
    expect(screen.getByText(/Observación del usuario — E013/)).toBeTruthy();
    expect(screen.getByText(/DNS no está funcionando/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Borrar observaciones'}));
    expect(screen.queryByText(/Observación del usuario/)).toBeNull();
  });
  it('does not silently collapse the E400 conflict between OEM sources', () => {
    render(<Bgw530WirelessPanel />);
    fireEvent.change(screen.getByLabelText('Luces ámbar intermitentes simultáneamente'), {target:{value:'2'}});
    fireEvent.click(screen.getByRole('button',{name:'Interpretar indicadores'}));
    expect(screen.getByText(/lo atribuye a falta de IP; el soporte web lo describe como error de SIM/)).toBeTruthy();
  });
  it('does not call illuminated Wi-Fi a verified Internet connection', () => {
    render(<Bgw530WirelessPanel />);
    fireEvent.change(screen.getByLabelText('Luz Wi-Fi'), {target:{value:'green'}});
    fireEvent.click(screen.getByRole('button',{name:'Interpretar indicadores'}));
    expect(screen.getByText(/conectividad a Internet sigue sin verificarse/)).toBeTruthy();
  });
});
