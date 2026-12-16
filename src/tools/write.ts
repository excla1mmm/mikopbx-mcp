import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { AuditLog, ChangeRecord } from "../audit.js";
import type { MikoPbxClient } from "../client.js";
import type { WriteArea } from "../config.js";
import { InputError, ok, run } from "../util.js";

/**
 * Tools that change the PBX. Each area is registered only when
 * MIKOPBX_ENABLE_WRITE names it (or is "true"), and the API key must also
 * have "write" rights for the paths it uses. Every tool takes dry_run, and
 * every real change goes to the change log.
 */

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

const dryRun = z
  .boolean()
  .optional()
  .describe("true: only show what would change, change nothing. Use it first and show the result to the user.");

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

/** Extension types that can ring as queue members. */
const QUEUE_MEMBER_TYPES = new Set(["SIP", "IAX", "EXTERNAL"]);

interface Extension {
  number: string;
  type: string;
  callerid?: string;
}

/** The extension with exactly this number, or an error that names the problem. */
async function findExtension(client: MikoPbxClient, number: string): Promise<Extension> {
  const found = await client.get<Extension[]>("/extensions", { search: number, limit: 50 });
  const ext = found.find((e) => e.number === number);
  if (!ext) throw new InputError(`Number ${number} does not exist on the PBX. Check list_extensions.`);
  return ext;
}

/** Run a change, log it (or its failure), and return the tool result. */
async function change(
  audit: AuditLog,
  base: Omit<ChangeRecord, "result" | "after">,
  apply: () => Promise<{ after: unknown; result: CallToolResult }>,
): Promise<CallToolResult> {
  try {
    const { after, result } = await apply();
    await audit.record({ ...base, after, result: "changed" });
    return result;
  } catch (err) {
    await audit.record({ ...base, result: "error", error: (err as Error).message });
    throw err;
  }
}

export function registerWriteTools(
  server: McpServer,
  client: MikoPbxClient,
  areas: ReadonlySet<WriteArea>,
  audit: AuditLog,
): void {
  if (areas.has("employees")) {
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
          mobile_number: z.string().max(32).optional().describe("Mobile number for call forwarding"),
          dry_run: dryRun,
        },
        annotations: WRITE,
      },
      (args) =>
        run(async () => {
          const existing = await client.get<Array<{ number: string; type: string; callerid?: string }>>("/extensions", {
            search: args.number,
            limit: 50,
          });
          const taken = existing.find((e) => e.number === args.number);
          if (taken) {
            throw new InputError(
              `Number ${args.number} is already used by ${taken.type} "${taken.callerid ?? ""}". Choose another number.`,
            );
          }
          const plan = { number: args.number, name: args.name, email: args.email, mobile_number: args.mobile_number };
          if (args.dry_run) return ok({ dry_run: true, would_create: plan, number_is_free: true });

          return change(audit, { tool: "create_employee", target: `employee ${args.number}`, before: null }, async () => {
            const created = await client.post<Record<string, unknown>>("/employees", {
              number: args.number,
              user_username: args.name,
              user_email: args.email ?? "",
              mobile_number: args.mobile_number ?? "",
              sip_secret: generateSipSecret(),
            });
            const after = { id: created.id, number: created.number, name: created.user_username };
            return {
              after,
              result: ok({
                created: true,
                ...after,
                note: "SIP password generated; see it in MikoPBX -> Employees to configure the phone.",
              }),
            };
          });
        }),
    );
  }

  if (areas.has("queues")) {
    server.registerTool(
      "add_queue_member",
      {
        title: "Add extension to a call queue",
        description: "Add an internal number to a call queue (by queue number or id). Existing members are kept.",
        inputSchema: {
          queue: z.string().describe("Queue number (e.g. 2001) or id (e.g. QUEUE-F383)"),
          extension: z
            .string()
            .regex(/^\d{2,15}$/)
            .describe("Number to add: an employee's internal number or a mobile number from list_extensions (type EXTERNAL)"),
          dry_run: dryRun,
        },
        annotations: { ...WRITE, idempotentHint: true },
      },
      ({ queue, extension, dry_run }) =>
        run(async () => {
          const q = await findQueue(client, queue);
          const members = (q.members ?? []).map((m, i) => ({ extension: m.extension, priority: m.priority ?? i }));
          const before = members.map((m) => m.extension);
          if (!before.includes(extension)) {
            const ext = await findExtension(client, extension);
            if (!QUEUE_MEMBER_TYPES.has(ext.type)) {
              throw new InputError(
                `Number ${extension} is a ${ext.type} ("${ext.callerid ?? ""}"), not a phone. ` +
                  "Queue members must be employee numbers (SIP/IAX) or their mobile numbers (EXTERNAL).",
              );
            }
          }
          if (before.includes(extension)) return ok({ changed: false, queue: q.extension, members: before });
          const priority = members.reduce((max, m) => Math.max(max, m.priority), -1) + 1;
          const next = [...members, { extension, priority }];
          if (dry_run) {
            return ok({ dry_run: true, queue: q.extension, members_before: before, members_after: next.map((m) => m.extension) });
          }
          return change(audit, { tool: "add_queue_member", target: `queue ${q.extension}`, before }, async () => {
            const updated = await client.patch<Queue>(`/call-queues/${encodeURIComponent(q.id)}`, { members: next });
            const after = (updated.members ?? next).map((m) => m.extension);
            return { after, result: ok({ changed: true, queue: q.extension, members: after }) };
          });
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
          dry_run: dryRun,
        },
        annotations: { ...WRITE, destructiveHint: true, idempotentHint: true },
      },
      ({ queue, extension, dry_run }) =>
        run(async () => {
          const q = await findQueue(client, queue);
          const members = (q.members ?? []).map((m, i) => ({ extension: m.extension, priority: m.priority ?? i }));
          const before = members.map((m) => m.extension);
          const rest = members.filter((m) => m.extension !== extension);
          if (rest.length === members.length) return ok({ changed: false, queue: q.extension, members: before });
          if (dry_run) {
            return ok({
              dry_run: true,
              queue: q.extension,
              members_before: before,
              members_after: rest.map((m) => m.extension),
              warning: rest.length === 0 ? "The queue would have no members left." : undefined,
            });
          }
          return change(audit, { tool: "remove_queue_member", target: `queue ${q.extension}`, before }, async () => {
            const updated = await client.patch<Queue>(`/call-queues/${encodeURIComponent(q.id)}`, { members: rest });
            const after = (updated.members ?? rest).map((m) => m.extension);
            return { after, result: ok({ changed: true, queue: q.extension, members: after }) };
          });
        }),
    );
  }

  if (areas.has("routes")) {
    server.registerTool(
      "set_incoming_route_destination",
      {
        title: "Change where an inbound rule sends calls",
        description:
          "Point an existing inbound routing rule (id from list_incoming_routes) to another extension, queue or IVR, " +
          "optionally with a new ring timeout. This changes where real customer calls go.",
        inputSchema: {
          rule_id: z.union([z.string(), z.number()]).describe("Rule id from list_incoming_routes"),
          destination: z.string().regex(/^[0-9A-Za-z_-]{2,20}$/).describe("Extension, queue or IVR number"),
          timeout_sec: z.number().int().min(3).max(7200).optional().describe("Ring timeout before the default route"),
          dry_run: dryRun,
        },
        annotations: { ...WRITE, destructiveHint: true, idempotentHint: true },
      },
      ({ rule_id, destination, timeout_sec, dry_run }) =>
        run(async () => {
          const id = encodeURIComponent(String(rule_id));
          const current = await client.get<Record<string, unknown>>(`/incoming-routes/${id}`);
          const before = { destination: current.extension, timeout_sec: current.timeout };
          const target = await findExtension(client, destination);
          const planned = { destination, destination_name: target.callerid, timeout_sec: timeout_sec ?? current.timeout };
          if (dry_run) return ok({ dry_run: true, rule_id: String(rule_id), before, after: planned });

          return change(
            audit,
            { tool: "set_incoming_route_destination", target: `incoming route ${String(rule_id)}`, before },
            async () => {
              const body: Record<string, unknown> = { extension: destination };
              if (timeout_sec !== undefined) body.timeout = timeout_sec;
              const updated = await client.patch<Record<string, unknown>>(`/incoming-routes/${id}`, body);
              const after = {
                destination: updated.extension,
                destination_name: updated.extension_represent,
                timeout_sec: updated.timeout,
              };
              return { after, result: ok({ rule_id: String(rule_id), before, after }) };
            },
          );
        }),
    );
  }
}
