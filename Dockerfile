# syntax=docker/dockerfile:1
# Multi-arch: the build stage runs on the build machine (the output is plain
# JavaScript), the runtime stage is pulled for each target platform.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ARG MCP_NAME=io.github.excla1mmm/mikopbx-mcp
ARG VERSION=dev
LABEL org.opencontainers.image.title="mikopbx-mcp" \
      org.opencontainers.image.description="MCP server for MikoPBX" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      io.modelcontextprotocol.server.name="${MCP_NAME}"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
# MCP over stdio: docker run -i --rm -e MIKOPBX_URL=... -e MIKOPBX_API_KEY=... ghcr.io/<owner>/mikopbx-mcp
# HTTP mode: add -p 8080:8080 -e MCP_HTTP_PORT=8080 -e MCP_HTTP_HOST=0.0.0.0 -e MCP_HTTP_TOKEN=...
ENTRYPOINT ["node", "/app/dist/index.js"]
