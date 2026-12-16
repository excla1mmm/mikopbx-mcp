#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, loadConfig } from "./config.js";
import { startHttp } from "./http.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

const HELP = `${SERVER_NAME} ${SERVER_VERSION}: MCP server for MikoPBX (REST API v3)

Configuration is read from environment variables:
  MIKOPBX_URL                 PBX web address, e.g. https://pbx.example.com (required)
  MIKOPBX_API_KEY             API key from System -> API keys (recommended)
  MIKOPBX_LOGIN / _PASSWORD   web admin login instead of an API key
  MIKOPBX_ENABLE_WRITE        false (default), true, or a list: employees,queues,routes
  MIKOPBX_ALLOW_RECORDINGS    true to enable get_call_recording (default false)
  MIKOPBX_AUDIT_LOG           file to append every change to (JSON lines)
  MIKOPBX_INSECURE_TLS        true to accept a self-signed PBX certificate
  MIKOPBX_CA_CERT             PEM file with the PBX certificate or its CA
  MIKOPBX_TIMEOUT_MS          request timeout (default 30000)
  MIKOPBX_MAX_RESPONSE_CHARS  largest tool response (default 60000)
  MCP_HTTP_PORT, MCP_HTTP_TOKEN, MCP_HTTP_HOST   serve Streamable HTTP instead of stdio

Docs: https://github.com/excla1mmm/mikopbx-mcp`;

function fatal(message: string): never {
  // stdout is the MCP channel; diagnostics go to stderr.
  console.error(`${SERVER_NAME}: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  if (process.argv.includes("--version")) {
    console.log(SERVER_VERSION);
    return;
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(HELP);
    return;
  }
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) fatal(err.message);
    throw err;
  }
  const write = config.writeAreas.size ? `write: ${[...config.writeAreas].join(",")}` : "read-only";
  const mode = `${config.apiKey ? "API key" : "login"}, ${write}${config.allowRecordings ? ", recordings ON" : ""}`;

  const httpPort = process.env.MCP_HTTP_PORT?.trim();
  if (httpPort) {
    const token = process.env.MCP_HTTP_TOKEN?.trim() ?? "";
    if (token.length < 24) fatal("MCP_HTTP_TOKEN must be set (at least 24 characters) when MCP_HTTP_PORT is used.");
    const port = Number(httpPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fatal(`MCP_HTTP_PORT is not a valid port: ${httpPort}`);
    const host = process.env.MCP_HTTP_HOST?.trim() || "127.0.0.1";
    startHttp(config, { port, host, token });
    console.error(`${SERVER_NAME} ${SERVER_VERSION} listening on http://${host}:${port}/mcp for ${config.baseUrl} (${mode})`);
    return;
  }

  const server = createServer(config);
  await server.connect(new StdioServerTransport());
  console.error(`${SERVER_NAME} ${SERVER_VERSION} connected to ${config.baseUrl} (${mode})`);
}

main().catch((err) => fatal((err as Error).stack ?? String(err)));
