# ATLAS orchestrator (apps/atlas-orchestrator) — deploy image
#
# Builds the whole repo (npm workspaces) and runs the orchestrator HTTP
# server (`npm run atlas:mcp:http` -> scripts/start-atlas-orchestrator.mjs),
# which serves POST /mcp plus /healthz and /readyz.
#
# No secrets are baked into this image. Every credential comes from the
# platform's environment variables at runtime (see docs/orchestrator-deploy.md).
# The image does NOT build apps/web; it only runs the orchestrator.

FROM node:24-slim

ENV NODE_ENV=production

WORKDIR /app

# Install dependencies reproducibly (all npm workspaces).
COPY package.json package-lock.json ./
COPY apps apps
COPY packages packages
COPY scripts scripts
RUN npm ci --omit=dev

USER node

# The orchestrator listens on $PORT (or $ATLAS_MCP_PORT, default 8788).
EXPOSE 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || process.env.ATLAS_MCP_PORT || 8788) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "run", "atlas:mcp:http"]
