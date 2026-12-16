import { MikoPbxError, type MikoPbxClient } from "./client.js";
import type { WriteArea } from "./config.js";

/** One API path (as named in MikoPBX -> System -> API keys) and the tools that need it. */
export interface PathNeed {
  path: string;
  /** Cheap GET used to see whether the key may read this path. */
  probe: string;
  query?: Record<string, string | number>;
  tools: string[];
}

export const READ_PATHS: PathNeed[] = [
  { path: "/api/v3/employees", probe: "/employees", query: { limit: 1 }, tools: ["list_employees", "get_employee"] },
  {
    path: "/api/v3/extensions",
    probe: "/extensions",
    query: { limit: 1 },
    tools: ["list_extensions", "get_missed_calls", "get_sip_auth_failures"],
  },
  {
    path: "/api/v3/cdr",
    probe: "/cdr:getMetadata",
    tools: ["get_call_history", "get_missed_calls", "get_call_stats_by_provider", "get_call_recording"],
  },
  { path: "/api/v3/pbx-status", probe: "/pbx-status:getActiveCalls", tools: ["get_active_calls"] },
  {
    path: "/api/v3/providers",
    probe: "/providers:getStatuses",
    tools: ["get_provider_statuses", "get_trunk_history", "get_system_health"],
  },
  { path: "/api/v3/incoming-routes", probe: "/incoming-routes", tools: ["list_incoming_routes"] },
  { path: "/api/v3/call-queues", probe: "/call-queues", tools: ["list_call_queues"] },
  { path: "/api/v3/ivr-menu", probe: "/ivr-menu", tools: ["list_ivr_menus"] },
  { path: "/api/v3/outbound-routes", probe: "/outbound-routes", tools: ["list_outbound_routes"] },
  { path: "/api/v3/off-work-times", probe: "/off-work-times", tools: ["get_work_schedule"] },
  { path: "/api/v3/sip", probe: "/sip:getStatuses", tools: ["get_online_phones", "get_sip_auth_failures", "get_system_health"] },
  { path: "/api/v3/firewall", probe: "/firewall:getBannedIps", tools: ["get_sip_auth_failures", "get_system_health"] },
  { path: "/api/v3/fail2ban", probe: "/fail2ban", tools: ["get_sip_auth_failures"] },
  { path: "/api/v3/system", probe: "/system:checkIfNewReleaseAvailable", tools: ["get_system_health"] },
  { path: "/api/v3/sysinfo", probe: "/sysinfo:getInfo", tools: ["get_system_health"] },
  { path: "/api/v3/storage", probe: "/storage:list", tools: ["get_system_health"] },
  { path: "/api/v3/advice", probe: "/advice", tools: ["get_system_health"] },
];

/** "write" rights each write area needs, in addition to "read". */
export const WRITE_PATHS: Record<WriteArea, { paths: string[]; tools: string[] }> = {
  employees: { paths: ["/api/v3/employees"], tools: ["create_employee"] },
  queues: { paths: ["/api/v3/call-queues"], tools: ["add_queue_member", "remove_queue_member"] },
  routes: { paths: ["/api/v3/incoming-routes"], tools: ["set_incoming_route_destination"] },
};

export interface PermissionReport {
  readable: string[];
  not_readable: Array<{ path: string; tools_affected: string[] }>;
  other_errors?: Array<{ path: string; error: string }>;
}

/** Try one cheap GET per path and sort the paths into readable and denied. */
export async function probeReadPaths(client: MikoPbxClient, needs = READ_PATHS): Promise<PermissionReport> {
  const results = await Promise.all(
    needs.map(async (need) => {
      try {
        await client.get(need.probe, need.query);
        return { need, status: "ok" as const };
      } catch (err) {
        const status = err instanceof MikoPbxError ? err.status : 0;
        if (status === 401 || status === 403) return { need, status: "denied" as const };
        return { need, status: "error" as const, error: (err as Error).message };
      }
    }),
  );
  const report: PermissionReport = {
    readable: results.filter((r) => r.status === "ok").map((r) => r.need.path),
    not_readable: results
      .filter((r) => r.status === "denied")
      .map((r) => ({ path: r.need.path, tools_affected: r.need.tools })),
  };
  const errors = results.filter((r) => r.status === "error");
  if (errors.length) report.other_errors = errors.map((r) => ({ path: r.need.path, error: r.error ?? "" }));
  return report;
}
