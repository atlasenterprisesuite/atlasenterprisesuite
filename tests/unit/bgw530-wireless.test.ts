import { describe, expect, it } from 'vitest';
import {
  ATLAS_WIRELESS_SSID, BGW530_INITIAL_OBSERVATION, BGW530_LOCAL_SETTINGS_URL,
  assessBgw530Observation, type Bgw530Observation
} from '../../apps/web/src/modules/device-os/bgw530Wireless';

const observe = (overrides: Partial<Bgw530Observation> = {}) =>
  assessBgw530Observation({...BGW530_INITIAL_OBSERVATION,...overrides});

describe('BGW530 / ATLAS Wireless manual LED diagnostics', () => {
  it('uses only the intended SSID and explicit local settings URL', () => {
    expect(ATLAS_WIRELESS_SSID).toBe('ATLAS-WIRELESS');
    expect(BGW530_LOCAL_SETTINGS_URL).toBe('http://192.168.1.254');
  });
  it('does not fabricate a live signal or Internet connection', () => {
    expect(observe()).toMatchObject({
      classification:'not-observed', errorCode:null, evidence:'manual-user-observation'
    });
    expect(observe({signalBars:4}).findings.join(' ')).toContain('no una prueba');
  });
  it('interprets Wi-Fi LED without declaring Internet verified', () => {
    expect(observe({wifiLed:'green'}).findings.join(' ')).toContain('sin verificarse');
    expect(observe({wifiLed:'off'}).classification).toBe('needs-investigation');
  });
  it('differentiates weak, acceptable and good mobile signal', () => {
    expect(observe({signalBars:1}).classification).toBe('signal-limited');
    expect(observe({signalBars:2}).classification).toBe('signal-limited');
    expect(observe({signalBars:3}).classification).toBe('normal-indicators');
    expect(observe({signalBars:4}).classification).toBe('normal-indicators');
  });
  it('maps the four documented amber patterns with an explicit E400 source conflict', () => {
    expect(observe({amberBlinkCount:1}).errorCode).toBe('E004');
    expect(observe({amberBlinkCount:2}).errorCode).toBe('E400');
    expect(observe({amberBlinkCount:2}).findings.join(' ')).toMatch(/PDF.*IP.*soporte web.*SIM/);
    expect(observe({amberBlinkCount:3}).errorCode).toBe('E403');
    expect(observe({amberBlinkCount:4}).errorCode).toBe('E013');
  });
  it('requires red power AND zero signal to identify E405', () => {
    expect(observe({powerLed:'red',signalBars:0}).errorCode).toBe('E405');
    expect(observe({powerLed:'green',signalBars:0}).errorCode).toBeNull();
    expect(observe({powerLed:'red',signalBars:1}).errorCode).toBeNull();
  });
  it('does not override an error with green Wi-Fi, or classify power-off as healthy', () => {
    expect(observe({amberBlinkCount:4,wifiLed:'green'}).classification).toBe('error-observed');
    expect(observe({powerLed:'off'}).classification).toBe('needs-investigation');
  });
});
