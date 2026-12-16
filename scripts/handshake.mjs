// Offline check of a built server: starts it over stdio (no PBX needed) and
// lists tools and prompts. Usage: node scripts/handshake.mjs [command args...]
// Default command: node dist/index.js. Example for Docker:
//   node scripts/handshake.mjs docker run -i --rm -e MIKOPBX_URL -e MIKOPBX_API_KEY mikopbx-mcp:test
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [command, ...args] = process.argv.length > 2
  ? process.argv.slice(2)
  : [process.execPath, new URL("../dist/index.js", import.meta.url).pathname];

const env = {
  ...process.env,
  MIKOPBX_URL: process.env.MIKOPBX_URL ?? "https://pbx.invalid",
  MIKOPBX_API_KEY: process.env.MIKOPBX_API_KEY ?? "handshake-only",
};
const transport = new StdioClientTransport({ command, args, env, stderr: "inherit" });
const client = new Client({ name: "handshake", version: "0.0.0" });
await client.connect(transport);

const info = client.getServerVersion();
const tools = (await client.listTools()).tools.map((t) => t.name);
const prompts = (await client.listPrompts()).prompts.map((p) => p.name);
await client.close();

console.log(`${info?.name} ${info?.version}: ${tools.length} tools, ${prompts.length} prompts`);
const expected = ["check_connection", "get_missed_calls", "get_system_health", "list_ivr_menus"];
const missing = expected.filter((t) => !tools.includes(t));
if (missing.length || prompts.length < 3) {
  console.error(`Missing tools: ${missing.join(", ") || "none"}; prompts: ${prompts.join(", ")}`);
  process.exit(1);
}
