import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MikoPbxClient } from "./client.js";
import type { Config } from "./config.js";
import { registerReadTools } from "./tools/read.js";
import { registerWriteTools } from "./tools/write.js";
import { ok, run } from "./util.js";

export const SERVER_NAME = "mikopbx-mcp";
export const SERVER_VERSION = "0.1.0";

export function createServer(config: Config, client = new MikoPbxClient(config)): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Tools for a MikoPBX phone system (Asterisk-based PBX). Times in call records are the PBX's local time. " +
        "Phone numbers are given as dialled. " +
        (config.enableWrite
          ? "Write tools are enabled: confirm every change with the user before calling them."
          : "The server is read-only; changes must be made in the MikoPBX web interface."),
    },
  );

  server.registerTool(
    "check_connection",
    {
      title: "Check PBX connection",
      description: "Check that the PBX is reachable and the credentials work. Shows the auth mode and whether write tools are enabled.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      run(async () => {
        await client.get("/system:ping");
        const employees = await client.get<{ recordsTotal?: number }>("/employees", { limit: 1 });
        return ok({
          pbx_url: config.baseUrl,
          reachable: true,
          authenticated: true,
          auth_mode: client.authMode,
          employees_total: employees.recordsTotal,
          write_tools_enabled: config.enableWrite,
        });
      }),
  );

  registerReadTools(server, client);
  if (config.enableWrite) registerWriteTools(server, client);
  return server;
}
