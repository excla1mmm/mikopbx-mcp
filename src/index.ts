#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, loadConfig } from "./config.js";
import { startHttp } from "./http.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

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
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) fatal(err.message);
    throw err;
  }
  const mode = `${config.apiKey ? "API key" : "login"}, ${config.enableWrite ? "write tools ON" : "read-only"}`;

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
