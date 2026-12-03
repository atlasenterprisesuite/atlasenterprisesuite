# Desplegar el orquestador de ATLAS (apps/atlas-orchestrator)

El orquestador es un proceso de Node que tiene que estar corriendo siempre:
sirve `POST /mcp` (protocolo MCP, herramientas `atlas.*`) más `/healthz` y
`/readyz`. Se arranca con `npm run atlas:mcp:http`, que ejecuta
`scripts/start-atlas-orchestrator.mjs` (Node con `--experimental-strip-types`,
puerto `$PORT` o `$ATLAS_MCP_PORT`, por defecto 8788).

Este documento cubre el despliegue en Railway, Render o Fly.io a partir del
`Dockerfile` de la raíz del repo. El `Dockerfile` no incluye secretos: todas
las credenciales llegan por variables de entorno de la plataforma.

## Estado

- Probado local: el orquestador arranca y responde en esta máquina
  (`/healthz` 200, `/mcp` con 6 herramientas de lectura para el actor
  Gemini, 2026-11-28). La imagen Docker **no** se pudo construir aquí
  (no hay Docker en esta máquina), así que el primer despliegue debe
  verificar el build en la plataforma elegida.
- La rama de este cambio es `chore/orchestrator-deploy` (base `main`).

## Variables de entorno (todas se ponen en la plataforma, nunca en el repo)

| Variable | Obligatoria | Notas |
|---|---|---|
| `PORT` | La pone la plataforma | Railway/Render la asignan; el orquestador la respeta |
| `ATLAS_TENANT_ID` | Sí | Ej. `test-tenant-001` en local; el de producción en ATLAS |
| `ATLAS_ORGANIZATION_ID` | Sí | La organización ATLAS que atiende |
| `ATLAS_PUBLIC_ORCHESTRATOR_URL` | Sí | URL pública del servicio, ej. `https://atlas-orchestrator.up.railway.app` (sin `/` final) |
| `ATLAS_PERSISTENCE_MODE` | Sí | `supabase` para producción (durable). `memory` solo para pruebas: `/readyz` da 503 `persistence_not_durable` |
| `SUPABASE_URL` | Sí, si `supabase` | URL del proyecto Supabase (`atlas-core`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Sí, si `supabase` | Service role key de Supabase. Secreto: solo en la plataforma |
| `ATLAS_ORCHESTRATOR_PERSISTENCE_TOKEN` | Según el modo | Token de persistencia del orquestador |
| `ATLAS_MCP_GEMINI_TOKEN` | Sí* | Token del actor lector Gemini (`atlas-gemini-analyst`, 6 herramientas de lectura) |
| `ATLAS_MCP_OPENAI_TOKEN` | Sí* | Token del actor lector OpenAI |
| `ATLAS_MCP_COPILOT_TOKEN` | Sí* | Token del actor lector Copilot (asistencia de ingeniería, nunca orquestador) |
| `ATLAS_MCP_*_WRITE_TOKEN` | No | Solo si se necesitan actores de escritura. Sin ellos, solo lectura |

\* Al menos un token de actor lector. Los tokens se generan por entorno y se
guardan solo en la plataforma; nunca se commitean. La autenticación es por
comparación con variables de entorno (ver `apps/atlas-orchestrator/src/runtime/auth.ts`).

## Railway (recomendado)

1. En Railway: New Project → Deploy from GitHub repo → `atlasenterprisesuite/atlasenterprisesuite`, rama con este cambio.
2. Railway detecta el `Dockerfile` (ver `railway.json`) y construye la imagen.
3. Variables → añade las de la tabla. Railway asigna `PORT` y el dominio público.
4. Settings → Healthcheck Path ya está en `/healthz` vía `railway.json`.
5. Deploy. El primer despliegue verifica el build de Docker.

## Render

1. En Render: New → Web Service → el repo, rama con este cambio. Render lee `render.yaml`.
2. El servicio usa el `Dockerfile` (`env: docker`), plan `free` (el
   `starter` pedía pago al crear por Blueprint; el servicio manual se
   creó en Free).
3. Environment → añade las variables de la tabla (Render asigna `PORT`).
4. Health check: `/healthz` (ya en `render.yaml`).
5. Deploy. `autoDeploy` está en `false` a propósito: los despliegues se lanzan a mano hasta que el primero se verifique.

## Fly.io

1. `fly launch --no-deploy` en la raíz del repo (genera `fly.toml`; no se commitea por defecto).
2. `fly secrets set ATLAS_TENANT_ID=... ATLAS_ORGANIZATION_ID=... SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... ATLAS_MCP_GEMINI_TOKEN=...` (y el resto de la tabla).
3. `fly deploy` (usa el `Dockerfile`). `fly.toml` debe fijar `internal_port = 8788` y un chequeo HTTP a `/healthz`.

## Verificación tras el despliegue

```bash
BASE=https://<tu-servicio>
curl -s $BASE/healthz          # esperada: {"status":"ok", ...}
curl -s $BASE/readyz          # con supabase: 200; con memory: 503 persistence_not_durable
curl -s $BASE/integrations/gemini  # 503 runtime_not_ready hasta configurar el proveedor real
```

Y la secuencia MCP (con el token del actor lector en `Authorization: Bearer`):

1. `POST /mcp` con `initialize` → 200, `atlas-mcp 0.1.0`, protocolo `2025-11-25`.
2. `POST /mcp` con `tools/list` → las 6 herramientas de lectura del actor.
3. Sin token → 401; con token incorrecto → 401.

## Lo que este despliegue NO incluye

- La web de ATLAS (`apps/web`): sigue en Cloudflare/Vercel como hasta ahora.
- Las funciones de `atlas-copilot` (gateway/council del megaorquestador): viven en Supabase Edge Functions, no en este servicio.
- El bot de Telegram: es un proceso aparte (ver `~/workspace/atlas-work/telegram-bot/`).
