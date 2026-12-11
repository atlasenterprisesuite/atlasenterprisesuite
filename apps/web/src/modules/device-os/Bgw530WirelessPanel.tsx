import React, { useState } from 'react';
import {
  ATLAS_WIRELESS_SSID, BGW530_LOCAL_SETTINGS_URL, BGW530_INITIAL_OBSERVATION,
  assessBgw530Observation,
  type Bgw530Observation, type Bgw530ObservedBars, type Bgw530AmberCount
} from './bgw530Wireless';

/** Manual and source-grounded router guidance: no router/API access or secrets. */
export function Bgw530WirelessPanel() {
  const [observed, setObserved] = useState<Bgw530Observation>(BGW530_INITIAL_OBSERVATION);
  const [evaluated, setEvaluated] = useState(false);
  const outcome = evaluated ? assessBgw530Observation(observed) : null;
  return (
    <section className="feature-card wide page-stack" aria-labelledby="bgw530-atlas-wireless-title">
      <div className="card-heading">
        <div>
          <p className="eyebrow">ATLAS Wireless · Gateway configuration</p>
          <h2 id="bgw530-atlas-wireless-title">BGW530-900 — ATLAS-WIRELESS</h2>
        </div>
        <span className="status-chip neutral">Local configuration · Not connected to ATLAS</span>
      </div>
      <p>
        Perfil de red propuesto: <strong>{ATLAS_WIRELESS_SSID}</strong>.
        Este nombre identifica el Wi-Fi; no cambia el proveedor, el firmware ni la conexión móvil del router.
      </p>
      <ol>
        <li>Conecta tu dispositivo autorizado a la red Wi-Fi actual del router.</li>
        <li>Abre el panel local, ve a <strong>Home Network → Wi-Fi → Advanced Options</strong> y utiliza directamente el código de acceso impreso en el equipo.</li>
        <li>Configura <strong>{ATLAS_WIRELESS_SSID}</strong> en los radios de 2.4 GHz y 5 GHz, con la misma contraseña privada.</li>
        <li>Conserva seguridad WPA2 según el manual; guarda los cambios y vuelve a unir tus dispositivos a la nueva red.</li>
        <li>Comprueba la navegación desde iPhone o Windows. El cambio de nombre por sí solo no verifica Internet.</li>
      </ol>
      <p>
        <a href={BGW530_LOCAL_SETTINGS_URL} target="_blank" rel="noopener noreferrer">
          Abrir configuración local del router (solo desde su red)
        </a>
      </p>
      <div className="notice">
        No pegues aquí contraseñas, Device Access Code, IMEI, ICCID o etiquetas con credenciales.
        No uses RESET ni modifiques SIM, firmware, DNS, firewall o puertos para cambiar el SSID.
      </div>

      <h3>Diagnóstico manual de luces</h3>
      <p>Solo interpreta los indicadores que observes. ATLAS no ha leído el dispositivo ni identificado su estado en tiempo real.</p>
      <label htmlFor="bgw530-signal-bars">Barras verdes de señal</label>
      <select id="bgw530-signal-bars" value={String(observed.signalBars)}
        onChange={e => { setObserved(old=>({...old,signalBars:e.target.value === 'unknown' ? 'unknown' : Number(e.target.value) as Bgw530ObservedBars})); setEvaluated(false); }}>
        <option value="unknown">Sin comprobar</option>
        {[0,1,2,3,4].map(n=><option key={n} value={n}>{n} barra{n===1?'':'s'}</option>)}
      </select>
      <label htmlFor="bgw530-amber-count">Luces ámbar intermitentes simultáneamente</label>
      <select id="bgw530-amber-count" value={String(observed.amberBlinkCount)}
        onChange={e => { setObserved(old=>({...old,amberBlinkCount:e.target.value === 'unknown' ? 'unknown' : Number(e.target.value) as Bgw530AmberCount})); setEvaluated(false); }}>
        <option value="unknown">Sin comprobar</option>
        {[0,1,2,3,4].map(n=><option key={n} value={n}>{n}</option>)}
      </select>
      <label htmlFor="bgw530-wifi-light">Luz Wi-Fi</label>
      <select id="bgw530-wifi-light" value={observed.wifiLed}
        onChange={e=>{setObserved(old=>({...old,wifiLed:e.target.value as Bgw530Observation['wifiLed']}));setEvaluated(false);}}>
        <option value="unknown">Sin comprobar</option><option value="green">Verde</option><option value="off">Apagada</option>
      </select>
      <label htmlFor="bgw530-power-light">Luz de alimentación</label>
      <select id="bgw530-power-light" value={observed.powerLed}
        onChange={e=>{setObserved(old=>({...old,powerLed:e.target.value as Bgw530Observation['powerLed']}));setEvaluated(false);}}>
        <option value="unknown">Sin comprobar</option><option value="green">Verde</option><option value="red">Roja</option><option value="off">Apagada</option>
      </select>
      <div className="filter-row">
        <button type="button" onClick={()=>setEvaluated(true)}>Interpretar indicadores</button>
        <button type="button" onClick={()=>{setObserved(BGW530_INITIAL_OBSERVATION);setEvaluated(false);}}>Borrar observaciones</button>
      </div>
      {outcome ? (
        <div className="notice" role="status" aria-live="polite">
          <strong>Observación del usuario — {outcome.errorCode || 'sin código de error confirmado'}</strong>
          <ul>{outcome.findings.map(item=><li key={item}>{item}</li>)}</ul>
        </div>
      ) : null}
      <p>
        <a href="https://www.att.com/es-us/support/article/internet/000103568/" target="_blank" rel="noopener noreferrer">
          Fuente oficial de configuración y errores BGW530
        </a>
        {' · '}
        <a href="https://www.att.com/es-us/scmsassets/support/internet/what-do-my-all-fi-hub-bgw530-lights-mean-english.pdf" target="_blank" rel="noopener noreferrer">
          Guía oficial de indicadores LED
        </a>
      </p>
    </section>
  );
}
