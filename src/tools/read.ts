import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MikoPbxClient } from "../client.js";
import { ok, pbxDate, phoneKey, run } from "../util.js";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

const limit = (max: number, def: number) =>
  z.number().int().min(1).max(max).optional().describe(`Maximum rows to return (1-${max}, default ${def})`);
const offset = z.number().int().min(0).optional().describe("Rows to skip, for paging");

const dateFrom = z
  .string()
  .optional()
  .describe('Period start in PBX local time: "YYYY-MM-DD" or "YYYY-MM-DD HH:MM". Default: 30 days ago');
const dateTo = z
  .string()
  .optional()
  .describe('Period end, inclusive: "YYYY-MM-DD" (whole day) or "YYYY-MM-DD HH:MM"');

/** One call (all legs with the same linkedid) as returned by GET /cdr. */
export interface CdrGroup {
  linkedid: string;
  start: string;
  src_num: string;
  src_name?: string;
  dst_num: string;
  dst_name?: string;
  did?: string;
  disposition: string;
  totalDuration?: number;
  totalBillsec?: number;
  records?: Array<Record<string, unknown>>;
}

interface CdrList {
  records: CdrGroup[];
  pagination: { total: number; limit: number; offset: number; hasMore: boolean };
}

/** Compact view of a call for the model; full legs only on request. */
export function summarizeCall(call: CdrGroup, includeLegs = false) {
  const legs = call.records ?? [];
  const summary: Record<string, unknown> = {
    linkedid: call.linkedid,
    start: call.start,
    from: call.src_num,
    from_name: call.src_name || undefined,
    to: call.dst_num,
    to_name: call.dst_name || undefined,
    did: call.did || undefined,
    status: call.disposition,
    duration_sec: call.totalDuration,
    talk_sec: call.totalBillsec,
    legs: legs.length,
    has_recording: legs.some((l) => Boolean(l.recordingfile)),
  };
  if (includeLegs) {
    summary.leg_details = legs.map((l) => ({
      id: l.id,
      start: l.start,
      answer: l.answer || undefined,
      end: l.endtime,
      from: l.src_num,
      to: l.dst_num,
      from_account: l.from_account,
      to_account: l.to_account,
      status: l.disposition,
      duration_sec: l.duration,
      talk_sec: l.billsec,
      transfer: l.transfer === "1" || l.transfer === 1 ? true : undefined,
      dtmf: l.dtmf_digits || undefined,
    }));
  }
  return summary;
}

/** Fetch all calls of a period, page by page, up to `max` calls. */
export async function fetchCalls(
  client: MikoPbxClient,
  query: Record<string, string | undefined>,
  max: number,
): Promise<{ calls: CdrGroup[]; total: number; truncated: boolean }> {
  const calls: CdrGroup[] = [];
  let total = 0;
  let off = 0;
  while (calls.length < max) {
    const page = Math.min(1000, max - calls.length);
    const data = await client.get<CdrList>("/cdr", { ...query, limit: page, offset: off });
    total = data.pagination?.total ?? data.records.length;
    calls.push(...data.records);
    if (!data.pagination?.hasMore || data.records.length === 0) break;
    off += data.records.length;
  }
  return { calls, total, truncated: total > calls.length };
}

/** A search text with letters is a name; MikoPBX's own CDR search only matches numbers. */
export function isNameSearch(search: string): boolean {
  return /\p{L}/u.test(search);
}

/** Calls scanned at most when searching by name. */
const NAME_SEARCH_SCAN = 2000;

/**
 * Search calls by caller ID name or employee name: find the internal numbers
 * whose name matches, read the calls of the period and keep those whose
 * caller/callee name matches or that involve one of those numbers.
 */
async function searchCallsByName(
  client: MikoPbxClient,
  filters: Record<string, string | undefined>,
  search: string,
  args: { limit?: number; offset?: number; include_legs?: boolean },
) {
  const needle = search.trim().toLowerCase();
  const exts = await client.get<Array<{ number: string; callerid?: string; name?: string }>>("/extensions", {
    limit: 5000,
  });
  const numbers = new Set(
    exts.filter((e) => String(e.callerid ?? e.name ?? "").toLowerCase().includes(needle)).map((e) => e.number),
  );
  const { calls, truncated } = await fetchCalls(client, { ...filters, sort: "start", order: "DESC" }, NAME_SEARCH_SCAN);
  const legNumbers = (c: CdrGroup) =>
    (c.records ?? []).flatMap((l) => [l.src_num, l.dst_num].map((n) => String(n ?? "")));
  const matched = calls.filter(
    (c) =>
      String(c.src_name ?? "").toLowerCase().includes(needle) ||
      String(c.dst_name ?? "").toLowerCase().includes(needle) ||
      [c.src_num, c.dst_num, ...legNumbers(c)].some((n) => numbers.has(n)),
  );
  const off = args.offset ?? 0;
  const lim = args.limit ?? 50;
  return {
    total: matched.length,
    has_more: off + lim < matched.length,
    matched_numbers: numbers.size ? [...numbers] : undefined,
    calls_scanned: calls.length,
    note: truncated
      ? `Only the newest ${calls.length} calls of the period were searched; narrow the period to search further back.`
      : undefined,
    calls: matched.slice(off, off + lim).map((c) => summarizeCall(c, args.include_legs)),
  };
}

export function registerReadTools(server: McpServer, client: MikoPbxClient): void {
  server.registerTool(
    "list_employees",
    {
      title: "List employees",
      description:
        "List PBX employees (users) with their internal number, mobile number and e-mail. Use `search` to find someone by name or number.",
      inputSchema: {
        search: z.string().optional().describe("Name, number or e-mail fragment"),
        limit: limit(1000, 100),
        offset,
      },
      annotations: READ_ONLY,
    },
    ({ search, limit: lim, offset: off }) =>
      run(async () => {
        const data = await client.get<{ data: unknown[]; recordsTotal: number; recordsFiltered: number }>(
          "/employees",
          { search, limit: lim ?? 100, offset: off, order: "number", orderWay: "ASC" },
        );
        return ok({ total: data.recordsFiltered ?? data.recordsTotal, employees: data.data });
      }),
  );

  server.registerTool(
    "get_employee",
    {
      title: "Get employee details",
      description:
        "Full card of one employee by id (from list_employees): SIP settings, call forwarding, mobile number. Passwords are never returned.",
      inputSchema: { id: z.union([z.string(), z.number()]).describe("Employee id from list_employees") },
      annotations: READ_ONLY,
    },
    ({ id }) => run(async () => ok(await client.get(`/employees/${encodeURIComponent(String(id))}`))),
  );

  server.registerTool(
    "list_extensions",
    {
      title: "List extensions (numbers)",
      description:
        "List all internal numbers of the PBX: phones (SIP/IAX), queues, IVR menus, conference rooms, parking slots, external numbers and dialplan applications.",
      inputSchema: {
        type: z
          .enum(["SIP", "IAX", "QUEUE", "IVR", "CONFERENCE", "EXTERNAL", "PARKING", "APPLICATION"])
          .optional()
          .describe("Only this kind of extension"),
        search: z.string().optional().describe("Number or name fragment"),
      },
      annotations: READ_ONLY,
    },
    ({ type, search }) =>
      run(async () => {
        // MikoPBX 2026.9.5 ignores the "type" query parameter, so filter here.
        const all = await client.get<Array<{ number: string; type: string; callerid?: string }>>("/extensions", {
          search,
          limit: 5000,
        });
        const extensions = all
          .filter((e) => !type || e.type.toUpperCase().split(" ").includes(type))
          .map((e) => ({ number: e.number, type: e.type, name: e.callerid || undefined }));
        return ok({ total: extensions.length, extensions });
      }),
  );

  server.registerTool(
    "get_call_history",
    {
      title: "Call history",
      description:
        "Call detail records (CDR) for a period, newest first. Each item is one call with all its legs merged. " +
        "Filter by caller, callee, status, or a free-text search (number or employee name). Times are PBX local time. " +
        "Without any filter MikoPBX returns the last 30 days.",
      inputSchema: {
        date_from: dateFrom,
        date_to: dateTo,
        from_number: z.string().optional().describe("Caller number (substring match)"),
        to_number: z.string().optional().describe("Called number (substring match)"),
        status: z
          .enum(["ANSWERED", "NOANSWER", "BUSY", "FAILED"])
          .optional()
          .describe("Only legs with this result. For missed calls prefer get_missed_calls"),
        search: z.string().optional().describe("Number or employee name to look for in caller, callee or DID"),
        include_legs: z.boolean().optional().describe("Add per-leg details (transfers, who answered)"),
        limit: limit(500, 50),
        offset,
      },
      annotations: READ_ONLY,
    },
    (args) =>
      run(async () => {
        const filters = {
          dateFrom: pbxDate(args.date_from, "date_from"),
          dateTo: pbxDate(args.date_to, "date_to"),
          src_num: args.from_number,
          dst_num: args.to_number,
          disposition: args.status,
        };
        if (args.search && isNameSearch(args.search)) {
          return ok(await searchCallsByName(client, filters, args.search, args));
        }
        const data = await client.get<CdrList>("/cdr", {
          ...filters,
          search: args.search,
          limit: args.limit ?? 50,
          offset: args.offset,
          sort: "start",
          order: "DESC",
        });
        return ok({
          total: data.pagination?.total,
          has_more: data.pagination?.hasMore,
          calls: data.records.map((c) => summarizeCall(c, args.include_legs)),
        });
      }),
  );

  server.registerTool(
    "get_missed_calls",
    {
      title: "Missed calls",
      description:
        "Calls in a period that nobody answered, with whether the caller was called back later in the same period " +
        "and a per-caller summary. By default only calls from outside (not from internal extensions).",
      inputSchema: {
        date_from: dateFrom,
        date_to: dateTo,
        scope: z
          .enum(["external", "all"])
          .optional()
          .describe('"external" (default): only callers that are not internal extensions; "all": internal calls too'),
        max_calls: z
          .number()
          .int()
          .min(1)
          .max(5000)
          .optional()
          .describe("How many calls of the period to scan at most (default 2000)"),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      run(async () => {
        const { calls, total, truncated } = await fetchCalls(
          client,
          {
            dateFrom: pbxDate(args.date_from, "date_from"),
            dateTo: pbxDate(args.date_to, "date_to"),
            sort: "start",
            order: "ASC",
          },
          args.max_calls ?? 2000,
        );

        let internal = new Set<string>();
        if ((args.scope ?? "external") === "external") {
          const ext = await client.get<Array<{ number: string; type: string }>>("/extensions", { limit: 5000 });
          internal = new Set(ext.filter((e) => e.type === "SIP" || e.type === "IAX").map((e) => e.number));
        }

        const missed = calls.filter((c) => c.disposition !== "ANSWERED" && !internal.has(c.src_num));
        const result = missed.map((call) => {
          const key = phoneKey(call.src_num);
          const callback = calls.find(
            (c) =>
              c.start > call.start &&
              c.disposition === "ANSWERED" &&
              key !== "" &&
              (phoneKey(c.dst_num) === key || phoneKey(c.src_num) === key),
          );
          return {
            ...summarizeCall(call),
            from: call.src_num,
            start: call.start,
            called_back: Boolean(callback),
            callback_at: callback?.start,
          };
        });

        const byCaller = new Map<string, { number: string; missed: number; last: string; called_back: boolean }>();
        for (const m of result) {
          const num = m.from;
          const entry = byCaller.get(num) ?? { number: num, missed: 0, last: "", called_back: false };
          entry.missed += 1;
          // Calls are in time order, so the last one decides whether the caller was called back.
          entry.last = m.start;
          entry.called_back = m.called_back;
          byCaller.set(num, entry);
        }

        return ok({
          calls_scanned: calls.length,
          calls_in_period: total,
          truncated,
          missed_count: result.length,
          not_called_back: result.filter((r) => !r.called_back).length,
          by_caller: [...byCaller.values()].sort((a, b) => b.missed - a.missed),
          missed_calls: result.reverse(),
        });
      }),
  );

  server.registerTool(
    "get_active_calls",
    {
      title: "Active calls",
      description: "Calls in progress right now: who is talking to whom, since when, and through which DID.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      run(async () => {
        const calls = await client.get<unknown[]>("/pbx-status:getActiveCalls");
        return ok({ active_calls: calls.length, calls });
      }),
  );

  server.registerTool(
    "get_provider_statuses",
    {
      title: "Trunk / provider status",
      description:
        "Registration status of SIP and IAX providers (trunks): online, offline, disabled, round-trip time and how long it has been in that state.",
      inputSchema: {
        type: z.enum(["SIP", "IAX"]).optional().describe("Only SIP or only IAX providers"),
      },
      annotations: READ_ONLY,
    },
    ({ type }) =>
      run(async () => {
        const data = await client.get<Record<string, Record<string, Record<string, unknown>>>>(
          "/providers:getStatuses",
          { type },
        );
        // MikoPBX ignores ?type, so filter here as well.
        const providers = Object.entries(data ?? {})
          .filter(([kind]) => !type || kind.toUpperCase() === type)
          .flatMap(([kind, list]) =>
          Object.values(list ?? {}).map((p) => ({
            id: p.id,
            kind,
            description: p.description,
            host: p.host,
            state: p.state,
            state_text: p.stateText,
            state_description: p.stateDescription,
            rtt_ms: p.rtt,
            state_duration_sec: p.stateDuration,
          })),
        );
        return ok({ providers });
      }),
  );

  server.registerTool(
    "list_incoming_routes",
    {
      title: "Incoming call routing",
      description:
        "Inbound routing rules: which provider and DID go to which extension, queue or IVR, with priority and timeout.",
      inputSchema: {
        provider_id: z
          .string()
          .optional()
          .describe('Only rules of this provider id (as in get_provider_statuses); "none" for rules without a provider'),
      },
      annotations: READ_ONLY,
    },
    ({ provider_id }) =>
      run(async () => {
        const rules = await client.get<Array<Record<string, unknown>>>("/incoming-routes", {
          providerid: provider_id,
          order: "priority",
          orderWay: "ASC",
        });
        // MikoPBX ignores ?providerid, so filter here as well.
        // The ids are the ones this tool shows: "any" for rules without a provider field.
        const selected = provider_id ? rules.filter((r) => String(r.providerid || "any") === provider_id) : rules;
        return ok({
          rules: selected.map((r) => ({
            id: r.id,
            priority: r.priority,
            rule: r.rule_represent,
            name: r.rulename || undefined,
            did: r.number || "any",
            provider_id: r.providerid || "any",
            provider: r.providerid_represent,
            provider_disabled: r.provider_disabled,
            destination: r.extension,
            destination_name: r.extension_represent,
            timeout_sec: r.timeout,
            note: r.note || undefined,
          })),
        });
      }),
  );

  server.registerTool(
    "list_call_queues",
    {
      title: "Call queues",
      description: "Call queues (hunt groups) with their number, strategy and member extensions.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      run(async () => {
        const queues = await client.get<Array<Record<string, unknown>>>("/call-queues");
        return ok({
          queues: queues.map((q) => ({
            id: q.id,
            number: q.extension,
            name: q.name,
            strategy: q.strategy,
            members: q.members,
            description: q.description || undefined,
          })),
        });
      }),
  );

  server.registerTool(
    "get_call_stats_by_provider",
    {
      title: "Call statistics by provider",
      description: "Number of calls, answered calls and talk time per provider (trunk) and direction for a period.",
      inputSchema: {
        date_from: z.string().describe('Period start in PBX local time: "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"'),
        date_to: z.string().describe('Period end, inclusive: "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"'),
        provider_id: z.string().optional().describe("Only this provider id, e.g. SIP-TRUNK-xxxx"),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      run(async () =>
        ok(
          await client.get("/cdr:getStatsByProvider", {
            dateFrom: pbxDate(args.date_from, "date_from"),
            dateTo: pbxDate(args.date_to, "date_to"),
            provider: args.provider_id,
          }),
        ),
      ),
  );
}
