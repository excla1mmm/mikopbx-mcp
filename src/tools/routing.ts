import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MikoPbxClient } from "../client.js";
import { ok, run } from "../util.js";
import { listWithDetails, READ_ONLY, type Row, text } from "./common.js";

const WEEKDAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function weekday(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isInteger(n) && WEEKDAYS[n] ? WEEKDAYS[n] : String(value);
}

/** Host of a calendar URL only: the full URL may carry a private token. */
function calendarHost(url: unknown): string | undefined {
  if (typeof url !== "string" || !url) return undefined;
  try {
    return new URL(url).host;
  } catch {
    return "(set)";
  }
}

export function describeScheduleRule(item: Row, full: Row): Row {
  const calType = String(full.calType || item.calType || "timeframe");
  const days =
    weekday(item.weekday_from ?? full.weekday_from) || weekday(item.weekday_to ?? full.weekday_to)
      ? `${weekday(item.weekday_from ?? full.weekday_from) ?? "?"} - ${weekday(item.weekday_to ?? full.weekday_to) ?? "?"}`
      : undefined;
  const time =
    item.time_from || item.time_to ? `${item.time_from || "0:00"} - ${item.time_to || "23:59"}` : undefined;
  const dates =
    item.date_from || item.date_to ? `${item.date_from || "?"} - ${item.date_to || item.date_from || "?"}` : undefined;
  const routeIds = (full.incomingRouteIds as unknown[] | undefined) ?? [];
  const action = String(full.action ?? item.action ?? "");
  return {
    id: item.id,
    name: item.name || item.description || undefined,
    priority: item.priority ?? full.priority ?? undefined,
    kind: calType === "timeframe" || calType === "" ? "time frame" : `external calendar (${calType})`,
    calendar_host: calType === "timeframe" || calType === "" ? undefined : calendarHost(full.calUrl),
    dates,
    weekdays: days,
    time,
    action: action === "playmessage" ? "play a message and hang up" : action === "extension" ? "send to extension" : action,
    audio_file: action === "playmessage" ? item.audio_message_id || text(full.audio_message_id_represent) : undefined,
    destination: action === "extension" ? full.extension || item.extension : undefined,
    destination_name: action === "extension" ? text(full.extension_represent) : undefined,
    applies_to: routeIds.length ? { incoming_route_ids: routeIds } : "all incoming routes",
    allowed_extensions:
      full.allowRestriction && Array.isArray(full.allowedExtensions) && full.allowedExtensions.length
        ? full.allowedExtensions
        : undefined,
  };
}

export function registerRoutingTools(server: McpServer, client: MikoPbxClient): void {
  server.registerTool(
    "list_ivr_menus",
    {
      title: "IVR (voice menus)",
      description:
        "Voice menus: their number, which digit leads where, the timeout destination and whether callers may dial any internal number.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      run(async () => {
        const menus = await listWithDetails(client, "/ivr-menu");
        return ok({
          ivr_menus: menus.map(({ item, full }) => ({
            id: item.id,
            number: item.extension,
            name: item.name,
            greeting: text(full.audio_message_id_represent),
            wait_for_input_sec: full.timeout ?? item.timeout,
            repeats: full.number_of_repeat ?? item.number_of_repeat,
            allow_dialing_any_extension: full.allow_enter_any_internal_extension,
            options: ((full.actions ?? item.actions ?? []) as Row[]).map((a) => ({
              digits: a.digits,
              destination: a.extension,
              destination_name: text(a.extension_represent ?? a.represent),
            })),
            on_timeout: full.timeout_extension ?? item.timeout_extension,
            on_timeout_name: text(full.timeout_extension_represent ?? item.timeout_extension_represent),
            description: item.description || undefined,
          })),
        });
      }),
  );

  server.registerTool(
    "list_outbound_routes",
    {
      title: "Outbound call routing",
      description:
        "Outbound rules in priority order: which dialled numbers go out through which provider (trunk), and how the number is changed.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      run(async () => {
        const routes = await client.get<Row[]>("/outbound-routes");
        return ok({
          note: "The first rule whose pattern matches the dialled number is used.",
          routes: [...routes]
            .sort((a, b) => Number(a.priority ?? 0) - Number(b.priority ?? 0))
            .map((r) => ({
              id: r.id,
              name: r.rulename,
              priority: r.priority,
              number_begins_with: r.numberbeginswith || "(any)",
              digits_after_prefix: r.restnumbers === -1 || r.restnumbers === "-1" ? "any" : r.restnumbers,
              strip_from_start: r.trimfrombegin || 0,
              prepend: r.prepend || undefined,
              provider_id: r.providerid,
              provider: text(r.providerid_represent),
              provider_disabled: r.provider_disabled,
              note: r.note || undefined,
            })),
        });
      }),
  );

  server.registerTool(
    "get_work_schedule",
    {
      title: "Working hours and holidays",
      description:
        "Off-work time rules: the days, hours and holiday dates when incoming calls get an off-hours message or go to another number, " +
        "and which incoming routes each rule applies to. Times are PBX local time. Use it to answer why calls were not answered at night or on holidays.",
      inputSchema: {
        include_past: z.boolean().optional().describe("Also list one-off date rules that have already ended (default false)"),
      },
      annotations: READ_ONLY,
    },
    ({ include_past }) =>
      run(async () => {
        const rules = await listWithDetails(client, "/off-work-times");
        const today = new Date().toISOString().slice(0, 10);
        const all = rules.map(({ item, full }) => describeScheduleRule(item, full));
        const shown = include_past
          ? all
          : all.filter((r, i) => {
              const to = String(rules[i]!.item.date_to || "");
              return !/^\d{4}-\d{2}-\d{2}$/.test(to) || to >= today;
            });
        return ok({
          note: "Calls that arrive inside any of these rules are handled by the rule's action instead of the normal route.",
          rules_total: all.length,
          hidden_past_rules: all.length - shown.length || undefined,
          rules: shown,
        });
      }),
  );
}
