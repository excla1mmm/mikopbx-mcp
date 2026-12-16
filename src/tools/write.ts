import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MikoPbxClient } from "../client.js";
import { InputError, ok, run } from "../util.js";

/**
 * Tools that change the PBX. They are registered only when
 * MIKOPBX_ENABLE_WRITE=true, and the API key must also have "write" rights
 * for the paths they use. MCP clients show each call to the user before it runs.
 */

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

interface Queue {
  id: string;
  extension: string;
  name: string;
  members: Array<{ extension: string; priority?: number }>;
}

/** Strong SIP password that satisfies MikoPBX's password policy. */
export function generateSipSecret(): string {
  return `Mcp-${randomBytes(18).toString("base64url")}9a`;
}

async function findQueue(client: MikoPbxClient, queue: string): Promise<Queue> {
  const queues = await client.get<Queue[]>("/call-queues");
  const found = queues.find((q) => q.id === queue || q.extension === queue);
  if (!found) {
    throw new InputError(
      `Queue "${queue}" not found. Known queues: ${queues.map((q) => `${q.extension} (${q.name})`).join(", ") || "none"}`,
    );
  }
  // The list holds members without priority; read the full record.
  return client.get<Queue>(`/call-queues/${encodeURIComponent(found.id)}`);
}

export function registerWriteTools(server: McpServer, client: MikoPbxClient): void {
  server.registerTool(
    "create_employee",
    {
      title: "Create employee",
      description:
        "Create a new employee with an internal SIP number. A strong SIP password is generated and NOT returned; " +
        "the administrator sees it in the MikoPBX web interface when configuring the phone.",
      inputSchema: {
        number: z.string().regex(/^\d{2,8}$/).describe("Internal number, e.g. 205"),
        name: z.string().min(1).max(100).describe("Full name"),
        email: z.string().email().optional(),
        mobile_number: z.string().optional().describe("Mobile number for call forwarding"),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        const created = await client.post<Record<string, unknown>>("/employees", {
          number: args.number,
          user_username: args.name,
          user_email: args.email ?? "",
          mobile_number: args.mobile_number ?? "",
          sip_secret: generateSipSecret(),
        });
        return ok({
          created: true,
          id: created.id,
          number: created.number,
          name: created.user_username,
          note: "SIP password generated; see it in MikoPBX -> Employees to configure the phone.",
        });
      }),
  );

  server.registerTool(
    "add_queue_member",
    {
      title: "Add extension to a call queue",
      description: "Add an internal number to a call queue (by queue number or id). Existing members are kept.",
      inputSchema: {
        queue: z.string().describe("Queue number (e.g. 2001) or id (e.g. QUEUE-F383)"),
        extension: z.string().regex(/^\d{2,8}$/).describe("Internal number to add"),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    ({ queue, extension }) =>
      run(async () => {
        const q = await findQueue(client, queue);
        const members = (q.members ?? []).map((m, i) => ({ extension: m.extension, priority: m.priority ?? i }));
        if (members.some((m) => m.extension === extension)) {
          return ok({ changed: false, queue: q.extension, members: members.map((m) => m.extension) });
        }
        const priority = members.reduce((max, m) => Math.max(max, m.priority), -1) + 1;
        members.push({ extension, priority });
        const updated = await client.patch<Queue>(`/call-queues/${encodeURIComponent(q.id)}`, { members });
        return ok({ changed: true, queue: q.extension, members: (updated.members ?? members).map((m) => m.extension) });
      }),
  );

  server.registerTool(
    "remove_queue_member",
    {
      title: "Remove extension from a call queue",
      description: "Remove an internal number from a call queue (by queue number or id).",
      inputSchema: {
        queue: z.string().describe("Queue number or id"),
        extension: z.string().describe("Internal number to remove"),
      },
      annotations: { ...WRITE, destructiveHint: true, idempotentHint: true },
    },
    ({ queue, extension }) =>
      run(async () => {
        const q = await findQueue(client, queue);
        const members = (q.members ?? []).map((m, i) => ({ extension: m.extension, priority: m.priority ?? i }));
        const rest = members.filter((m) => m.extension !== extension);
        if (rest.length === members.length) {
          return ok({ changed: false, queue: q.extension, members: members.map((m) => m.extension) });
        }
        const updated = await client.patch<Queue>(`/call-queues/${encodeURIComponent(q.id)}`, { members: rest });
        return ok({ changed: true, queue: q.extension, members: (updated.members ?? rest).map((m) => m.extension) });
      }),
  );

  server.registerTool(
    "set_incoming_route_destination",
    {
      title: "Change where an inbound rule sends calls",
      description:
        "Point an existing inbound routing rule (id from list_incoming_routes) to another extension, queue or IVR, optionally with a new ring timeout.",
      inputSchema: {
        rule_id: z.union([z.string(), z.number()]).describe("Rule id from list_incoming_routes"),
        destination: z.string().regex(/^[0-9A-Za-z_-]{2,20}$/).describe("Extension, queue or IVR number"),
        timeout_sec: z.number().int().min(3).max(7200).optional().describe("Ring timeout before the default route"),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    ({ rule_id, destination, timeout_sec }) =>
      run(async () => {
        const id = encodeURIComponent(String(rule_id));
        const before = await client.get<Record<string, unknown>>(`/incoming-routes/${id}`);
        const body: Record<string, unknown> = { extension: destination };
        if (timeout_sec !== undefined) body.timeout = timeout_sec;
        const after = await client.patch<Record<string, unknown>>(`/incoming-routes/${id}`, body);
        return ok({
          rule_id: String(rule_id),
          before: { destination: before.extension, timeout_sec: before.timeout },
          after: { destination: after.extension, destination_name: after.extension_represent, timeout_sec: after.timeout },
        });
      }),
  );
}
