// Live smoke test: starts the built server over stdio and calls every tool.
// Usage: MIKOPBX_URL=... MIKOPBX_API_KEY=... node scripts/smoke.mjs [toolName '{"json":"args"}']
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL("../dist/index.js", import.meta.url).pathname],
  env: { ...process.env },
  stderr: "inherit",
});
const client = new Client({ name: "smoke", version: "0.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log("TOOLS:", tools.map((t) => t.name).join(", "));
const { prompts } = await client.listPrompts();
console.log("PROMPTS:", prompts.map((p) => p.name).join(", "));
let failures = 0;

const calls = process.argv[2]
  ? [[process.argv[2], JSON.parse(process.argv[3] ?? "{}")]]
  : [
      ["check_connection", {}],
      ["list_employees", { limit: 3 }],
      ["list_extensions", { type: "QUEUE" }],
      ["get_call_history", { date_from: "2026-12-14", date_to: "2026-12-15", limit: 5 }],
      ["get_missed_calls", { date_from: "2026-12-01", date_to: "2026-12-16" }],
      ["get_active_calls", {}],
      ["get_provider_statuses", {}],
      ["list_incoming_routes", {}],
      ["list_call_queues", {}],
      ["get_call_stats_by_provider", { date_from: "2026-12-14", date_to: "2026-12-15" }],
      ["list_ivr_menus", {}],
      ["list_outbound_routes", {}],
      ["get_work_schedule", {}],
      ["get_online_phones", {}],
      ["get_sip_auth_failures", {}],
      ["get_system_health", {}],
      ...(tools.some((t) => t.name === "get_trunk_history")
        ? [["get_trunk_history", { provider_id: process.env.SMOKE_PROVIDER_ID ?? "SIP-TRUNK-34F7CAFE" }]]
        : []),
      ...(tools.some((t) => t.name === "get_call_recording") && process.env.SMOKE_LINKEDID
        ? [["get_call_recording", { linkedid: process.env.SMOKE_LINKEDID }]]
        : []),
    ];
for (const [name, args] of calls) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? "";
  if (res.isError) failures++;
  console.log(`\n### ${name} ${res.isError ? "ERROR" : "ok"}\n${text.slice(0, Number(process.env.SMOKE_CHARS ?? 1500))}`);
}
await client.close();
if (process.env.SMOKE_STRICT && failures) {
  console.error(`${failures} tool call(s) failed`);
  process.exit(1);
}
