# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
LABEL org.opencontainers.image.title="mikopbx-mcp" \
      org.opencontainers.image.description="MCP server for MikoPBX" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
# MCP over stdio: run with `docker run -i --rm -e MIKOPBX_URL=... -e MIKOPBX_API_KEY=... mikopbx-mcp`
ENTRYPOINT ["node", "/app/dist/index.js"]
