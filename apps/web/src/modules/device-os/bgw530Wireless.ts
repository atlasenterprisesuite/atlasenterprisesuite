/**
 * BGW530 user-observed LEDs, not network telemetry or carrier/device attestation.
 * Source: the OEM BGW530 LED PDF and support article 000103568.
 * The PDF and article conflict on E400; do not infer a definite cause.
 */
export const ATLAS_WIRELESS_SSID = 'ATLAS-WIRELESS' as const;
export const BGW530_LOCAL_SETTINGS_URL = 'http://192.168.1.254' as const;

export type Bgw530ObservedBars = 'unknown' | 0 | 1 | 2 | 3 | 4;
export type Bgw530ObservedLed = 'unknown' | 'green' | 'off' | 'red';
export type Bgw530AmberCount = 'unknown' | 0 | 1 | 2 | 3 | 4;
export type Bgw530Observation = Readonly<{
  signalBars: Bgw530ObservedBars;
  wifiLed: Bgw530ObservedLed;
  powerLed: Bgw530ObservedLed;
  amberBlinkCount: Bgw530AmberCount;
}>;
export type Bgw530Assessment = Readonly<{
  classification: 'not-observed' | 'normal-indicators' | 'signal-limited' | 'error-observed' | 'needs-investigation';
  errorCode: 'E004' | 'E400' | 'E403' | 'E013' | 'E405' | null;
  findings: readonly string[];
  evidence: 'manual-user-observation';
}>;

export const BGW530_INITIAL_OBSERVATION: Bgw530Observation = {
  signalBars: 'unknown',
  wifiLed: 'unknown',
  powerLed: 'unknown',
  amberBlinkCount: 'unknown'
};

export function assessBgw530Observation(input: Bgw530Observation): Bgw530Assessment {
  const findings: string[] = [];
  let errorCode: Bgw530Assessment['errorCode'] = null;
  let classification: Bgw530Assessment['classification'] = 'not-observed';

  if (input.powerLed === 'off') {
    findings.push('El indicador de alimentación está apagado: comprueba el cable y la fuente de energía del equipo.');
    classification = 'needs-investigation';
  } else if (input.amberBlinkCount !== 'unknown' && input.amberBlinkCount > 0) {
    classification = 'error-observed';
    const errors = {
      1: ['E004', 'Una luz ámbar intermitente: el equipo no obtuvo una dirección IP.'],
      2: ['E400', 'Dos luces ámbar intermitentes: la guía PDF lo atribuye a falta de IP; el soporte web lo describe como error de SIM. Causa no resuelta; verificar en el panel oficial.'],
      3: ['E403', 'Tres luces ámbar intermitentes: falla la autenticación del servicio móvil.'],
      4: ['E013', 'Cuatro luces ámbar intermitentes: DNS no está funcionando.']
    } as const;
    const [code, message] = errors[input.amberBlinkCount as 1|2|3|4];
    errorCode = code;
    findings.push(message);
  } else if (input.powerLed === 'red' && input.signalBars === 0) {
    errorCode = 'E405';
    classification = 'error-observed';
    findings.push('E405: sin indicadores de señal y alimentación roja; no se detecta una conexión móvil 5G/LTE.');
  } else {
    if (input.signalBars === 1) {
      findings.push('Una barra verde: señal débil; valora una ubicación mejor sin desconectar el equipo durante una actualización.');
      classification = 'signal-limited';
    } else if (input.signalBars === 2) {
      findings.push('Dos barras verdes: señal aceptable, no una prueba de acceso a Internet.');
      classification = 'signal-limited';
    } else if (input.signalBars === 3 || input.signalBars === 4) {
      findings.push('Tres o cuatro barras verdes: buena señal móvil, no una prueba de que Internet esté funcionando.');
      classification = 'normal-indicators';
    } else if (input.signalBars === 0 && input.powerLed === 'green') {
      findings.push('Ninguna barra de señal observada; comprueba si el equipo está iniciando o buscando señal.');
      classification = 'needs-investigation';
    }
    if (input.powerLed === 'red') {
      findings.push('La alimentación roja indica error; sin un patrón LED identificable no se puede determinar la causa.');
      classification = 'needs-investigation';
    }
  }

  if (input.wifiLed === 'green') {
    findings.push('Indicador Wi-Fi verde: la radio Wi-Fi está activada; la conectividad a Internet sigue sin verificarse.');
    if (classification === 'not-observed') classification = 'normal-indicators';
  } else if (input.wifiLed === 'off') {
    findings.push('Indicador Wi-Fi apagado: las radios Wi-Fi están desactivadas. El acceso por Ethernet puede continuar.');
    if (classification !== 'error-observed') classification = 'needs-investigation';
  }
  if (findings.length === 0) {
    findings.push('Selecciona los indicadores que observes físicamente. No se han realizado mediciones ni conexiones.');
  }
  return {classification, errorCode, findings, evidence:'manual-user-observation'};
}
