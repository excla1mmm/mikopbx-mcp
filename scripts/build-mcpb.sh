#!/usr/bin/env bash
# Build the Claude Desktop extension (.mcpb) from a clean copy of the project.
# Output: build/mikopbx-mcp-<version>.mcpb and its .sha256
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p 'require("./package.json").version')
STAGE=build/mcpb
rm -rf build && mkdir -p "$STAGE"

npm run build
cp -r dist manifest.json package.json package-lock.json LICENSE README.md "$STAGE"/
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && rm package-lock.json)

MCPB="npx --yes @anthropic-ai/mcpb@2"
$MCPB validate "$STAGE/manifest.json"
$MCPB pack "$STAGE" "build/mikopbx-mcp-$VERSION.mcpb"
(cd build && sha256sum "mikopbx-mcp-$VERSION.mcpb" > "mikopbx-mcp-$VERSION.mcpb.sha256" && cat "mikopbx-mcp-$VERSION.mcpb.sha256")
