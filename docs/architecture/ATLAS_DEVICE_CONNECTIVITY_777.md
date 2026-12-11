# ATLAS Device OS — Internet & Device Connectivity 777

Date: 2026-11-13
Status: draft PR; read-only code integration; no production verification.

## Reused components

- Existing Device OS route and Local Control Plane (organization-scoped, authorized local-agent APIs).
- Existing Local Network Access allowlist. This change does not expand it or scan networks.
- Network Sentinel user-reported quality measurement; the new dashboard never fabricates a measurement.
- Work Computer Operations advanced network guidance and production-route diagnostics.

## Current integrated vertical slice

The Device OS page displays registered devices from the canonical Local Control API and safely projects:
1. Recent agent reporting with active, unexpired mTLS certificate metadata, or an explicit stale/offline/unverified reason.
2. Separate **not-measured** states for general Internet, Wi-Fi, cellular and VPN.
3. A user-initiated GET of the current ATLAS origin with no credentials, redirects or persistence. Its result is intentionally labeled **ATLAS HTTP origin**, not Internet connectivity.
4. Windows user-provided JSON with strict allowed fields; triage warns on missing adapters, failed DNS and unreachable TCP 443, but never certifies VPN health. Reports older than 15 minutes (or future dated) are stale.
5. iPhone manual Wi-Fi, cellular, Hotspot and VPN inputs remain in React memory only, are resettable and provide context-specific troubleshooting without asserting device access.

An opt-in read-only Windows script at `scripts/network/atlas-windows-connectivity.ps1` can print a sanitized local JSON report; the browser validates a strict schema and displays it as user-provided evidence only. It never uploads reports, exposes IP/SSID/password/key data, or claims that an active WireGuard interface proves a VPN tunnel is working.

The page refreshes without retaining stale connected-looking values after an API permission or transport failure. No passwords, router administration, Wi-Fi enumeration, carrier subscriptions, WireGuard keys or raw IP telemetry are collected.

## Trust and ownership boundaries

- This browser feature cannot read iOS network interfaces or manage Personal Hotspot / cellular; Apple OS permissions remain authoritative.
- It cannot manage Windows adapters, services or WireGuard tunnels without a separately installed and enrolled local agent capability with signed native adapter.
- A local-agent heartbeat, healthy device or successful HTTP route probe does not imply Internet or VPN works.
- Device and agent inventory comes from the existing authenticated, organization-scoped API. The client additionally refuses to join agent/device records across organization IDs.
- No background auto-scans or unauthorized network probes, no automatic association with hotel/public Wi-Fi, no changes to host firewalls, VPN or DNS.
- Future mutating commands require capability declaration, organization RBAC/RLS, audit, fresh authorization, and ATLAS Approval Center on risky actions.

## TDD and acceptance matrix

- [x] Pure model, negative unit tests, read-only Windows diagnostics assessment and iPhone manual guidance authored.
- [x] Device OS page integration, sanitized Windows diagnostic script, and local JSON parser authored.
- [ ] Exact-current-head Vitest and TypeScript against complete repository dependencies (CI evidence required). Prior SHA 2167a541 showed 1 failed assertion for invalid-origin validation order; fixed in later commit, but do not inherit previous test results.
- [ ] Exact PR-head SHA check runs complete.
- [ ] Browser E2E on authenticated Device OS and iPhone VoiceOver/accessibility.
- [ ] Authorized enrolled Windows agent with independent verified connectivity telemetry.
- [ ] WireGuard adapter read-only telemetry with real consent and no private key capture.
- [ ] Separate authorization for merge / production deployment and exact-deployed-SHA verification.

P0: if any required authorization, cross-organization isolation, source provenance or evidence check fails, retain **NO-GO**. Do not label deployment completed from source code alone.

## BGW530-900 official source integration — 2026-12-11

**User-provided sources, read and checked:**

- Official support article (last updated 2026-09-23): https://www.att.com/es-us/support/article/internet/000103568/
- Official seven-page LED guide: https://www.att.com/es-us/scmsassets/support/internet/what-do-my-all-fi-hub-bgw530-lights-mean-english.pdf

The existing Device OS route now mounts a read-only `Bgw530WirelessPanel` with:

- A proposed SSID, `ATLAS-WIRELESS`, using the model's documented 2.4 GHz and 5 GHz Wi-Fi configuration, with no password or access-code entry in ATLAS.
- Direct, user-initiated navigation to the documented local gateway UI `http://192.168.1.254`, never a cross-origin browser fetch or proxy.
- Instructions derived from `Home Network → Wi-Fi → Advanced Options`; WPA-2 is the compatibility option documented for this model. The two radios may have distinct names/passwords, but using the same SSID and passphrase is recommended.
- Manually observed signal bars, Wi-Fi LED, power LED and amber blinking count, interpreted by a pure classifier without inventing telemetry or changing settings.
- A reset button to erase on-page user observations.

**Error code source conflict (fail closed):** The PDF page 5 describes two amber flashes / E400 as no IP address, while the September 23, 2026 support article calls it a SIM error. The UI reports both with explicit disagreement and does not claim an independently verified cause. E004=no IP, E403=mobile authentication failure, E013=DNS malfunction and E405=no mobile signal are consistent enough to label as manual indications, not verified network diagnoses.

**Other OEM limitations:**

- One/two solid green signal bars indicate poor/acceptable mobile signal; three/four indicate strong mobile signal, not Internet service.
- A solid green Wi-Fi LED indicates enabled Wi-Fi radios, not WAN reachability.
- The front Wi-Fi button toggles Wi-Fi, whereas the rear RESET button is unrelated to SSID changes. Do not reset, change SIM/service or force firmware to rebrand an SSID.
- USB-C on the back is described as unused; there are two 1 Gbps Ethernet LAN connectors (PDF page 7).
- Never record or share the user's photographed Wi-Fi passphrase, administrative code, IMEI, ICCID, MAC address or serial in repository files, logs or evidence.

**Verification:**
- [x] Model-specific source-derived pure classifier and negative tests authored.
- [x] Model-specific React interaction tests and Device OS route integration authored.
- [ ] Exact-head `npm run test:unit`, `npm run typecheck`, `npm run build`, accessibility and CI (must inspect current commit's outcome).
- [ ] Authorized user-confirmed physical SSID change and iPhone Internet navigation.
- [ ] Local agent/router adapter identity, read authorization and production-deployment evidence.

The module is a user-guided local gateway configuration flow, **not a carrier change, own-RAN deployment or remotely controlled router**. No production mutation.
