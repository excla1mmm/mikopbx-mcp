import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MikoPbxError, type MikoPbxClient } from "../client.js";
import { InputError, ok, run } from "../util.js";
import { MIN_MIKOPBX_VERSION } from "../version.js";
import { limit, mapLimited, READ_ONLY, type Row } from "./common.js";

/** Unix seconds as "YYYY-MM-DD HH:MM:SS" in the PBX time zone (or UTC). */
export function pbxTime(unix: unknown, timeZone?: string): string | undefined {
  const n = Number(unix);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const date = new Date(n * 1000);
  try {
    const parts = new Intl.DateTimeFormat("sv-SE", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(date);
    return parts.replace("T", " ");
  } catch {
    return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  }
}

/** Compare MikoPBX versions like "2026.9.5" (missing parts count as 0). */
export function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map((x) => parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** Sections of the sysinfo text report that are safe and useful to show. */
export function parseSysinfo(content: string): Row {
  const sections = new Map<string, string>();
  const re = /─+\s*([A-Za-z][A-Za-z /]*?)\s*─+\n([\s\S]*?)(?=\n[^\n]*─{5,}|$)/g;
  for (const m of content.matchAll(re)) sections.set(m[1]!.trim(), m[2]!.trim());
  const mem = sections.get("MemInfo") ?? "";
  const free = sections.get("Free") ?? "";
  const num = (name: string) => {
    const m = new RegExp(`${name}\\s*=\\s*([\\d.]+)`).exec(mem);
    return m ? Math.round(Number(m[1])) : undefined;
  };
  const uptime = sections.get("Uptime");
  const load = uptime ? /load average:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(uptime) : null;
  const up = uptime ? /up\s+(.+?),\s+\d+\s+users?/.exec(uptime) : null;
  return {
    version: sections.get("PBXVersion")?.split("\n")[0]?.trim(),
    machine: /Machine hardware:\s*(.+)/.exec(sections.get("Environment") ?? "")?.[1]?.trim(),
    uptime: up?.[1]?.trim(),
    load_average: load ? { "1m": Number(load[1]), "5m": Number(load[2]), "15m": Number(load[3]) } : undefined,
    cpu_load_percent: sections.has("CPU load") ? Number(sections.get("CPU load")) : undefined,
    memory_mb: mem || free ? memory(mem ? { total: num("total"), free: num("free") } : {}, free) : undefined,
  };
}

/** Add "available" and swap figures from the `free` table (values in KiB) to the MemInfo numbers. */
function memory(base: { total?: number; free?: number }, free: string): Row {
  const row = (name: string) => {
    const m = new RegExp(`^${name}:\\s+(.+)$`, "m").exec(free);
    return m ? m[1]!.trim().split(/\s+/).map(Number) : undefined;
  };
  const mb = (kib: number | undefined) => (kib === undefined || !Number.isFinite(kib) ? undefined : Math.round(kib / 1024));
  const ram = row("Mem");
  const swap = row("Swap");
  return {
    total: base.total ?? mb(ram?.[0]),
    free: base.free ?? mb(ram?.[2]),
    available: mb(ram?.[5]),
    swap_total: mb(swap?.[0]),
    swap_used: mb(swap?.[1]),
  };
}

/**
 * Disk usage in percent. Some MikoPBX installations report usage_percentage
 * and used_space as 0, so fall back to size and free space (an estimate:
 * size is the whole disk, free space the mounted partition).
 */
export function diskUsage(d: Row): { percent: number; estimated: boolean } {
  const reported = Number(d.usage_percentage);
  if (reported > 0) return { percent: reported, estimated: false };
  const used = Number(d.used_space);
  const free = Number(d.free_space);
  const size = Number(d.size);
  if (used > 0 && free >= 0) return { percent: Math.round((used / (used + free)) * 1000) / 10, estimated: false };
  if (size > 0 && free >= 0 && free <= size) {
    return { percent: Math.round(((size - free) / size) * 1000) / 10, estimated: true };
  }
  return { percent: Number.isFinite(reported) ? reported : 0, estimated: false };
}

/** Memory problems worth an administrator's attention. */
export function memoryProblems(mem: Row | undefined): string[] {
  if (!mem) return [];
  const total = Number(mem.total);
  const available = Number(mem.available);
  const swapUsed = Number(mem.swap_used);
  const out: string[] = [];
  if (total > 0 && available >= 0 && Number.isFinite(available) && available < total * 0.1) {
    out.push(`Low memory: ${available} MB of ${total} MB available`);
  }
  if (total > 0 && swapUsed > total * 0.5) {
    out.push(`Heavy swapping: ${swapUsed} MB of swap in use with ${total} MB of RAM; the PBX may answer slowly`);
  }
  return out;
}

/** Readable text for MikoPBX advice keys such as "adv_YouUseDefaultWebPassword". */
export function adviceText(key: string): string {
  return key
    .replace(/^adv_/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
}

type Part<T> = { ok: true; value: T } | { ok: false; error: string };

async function part<T>(fn: () => Promise<T>): Promise<Part<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    const status = err instanceof MikoPbxError ? err.status : 0;
    return {
      ok: false,
      error: status === 401 || status === 403 ? "no access for this API key" : (err as Error).message,
    };
  }
}

function value<T, R>(p: Part<T>, map: (v: T) => R): R | { unavailable: string } {
  return p.ok ? map(p.value) : { unavailable: p.error };
}

/** Ids of all SIP and IAX providers, or undefined when they cannot be read. */
async function knownProviderIds(client: MikoPbxClient): Promise<string[] | undefined> {
  try {
    const data = await client.get<Record<string, Record<string, Row>>>("/providers:getStatuses");
    return Object.values(data ?? {}).flatMap((list) => Object.keys(list ?? {}));
  } catch {
    return undefined;
  }
}

export function registerStatusTools(server: McpServer, client: MikoPbxClient): void {
  server.registerTool(
    "get_online_phones",
    {
      title: "Phones online",
      description:
        "Which internal SIP numbers have a registered phone right now, with the device address and round-trip time.",
      inputSchema: {
        only: z.enum(["online", "offline"]).optional().describe("Show only online or only offline numbers"),
      },
      annotations: READ_ONLY,
    },
    ({ only }) =>
      run(async () => {
        const data = await client.get<Record<string, Row>>("/sip:getStatuses");
        const phones = Object.values(data ?? {}).map((p) => {
          const devices = Array.isArray(p.devices) ? (p.devices as Row[]) : [];
          const online = String(p.status ?? "").toLowerCase() === "available" || devices.length > 0;
          return {
            number: p.extension,
            name: p.callerid || undefined,
            online,
            status: p.status,
            rtt_ms: p.rtt ?? undefined,
            devices: devices.length ? devices : undefined,
          };
        });
        const shown = only ? phones.filter((p) => p.online === (only === "online")) : phones;
        return ok({
          online: phones.filter((p) => p.online).length,
          offline: phones.filter((p) => !p.online).length,
          phones: shown,
        });
      }),
  );

  server.registerTool(
    "get_trunk_history",
    {
      title: "Trunk registration history",
      description:
        "Recent registration events of one provider (trunk): when it went offline or came back. Provider ids come from get_provider_statuses.",
      inputSchema: {
        provider_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("Provider id, e.g. SIP-TRUNK-xxxx"),
        limit: limit(500, 50),
      },
      annotations: READ_ONLY,
    },
    ({ provider_id, limit: lim }) =>
      run(async () => {
        let data: Row;
        try {
          data = await client.get<Row>(`/providers/${encodeURIComponent(provider_id)}:getHistory`, {
            limit: lim ?? 50,
          });
        } catch (err) {
          // MikoPBX answers an unknown provider id with "endpoint not found"; tell that apart from an old PBX.
          if (!(err instanceof MikoPbxError) || err.status !== 404) throw err;
          const known = await knownProviderIds(client);
          if (known && !known.includes(provider_id)) {
            throw new InputError(
              `No provider with id "${provider_id}". Known ids: ${known.join(", ") || "none"} (see get_provider_statuses).`,
            );
          }
          throw err;
        }
        const provider = (data.provider ?? {}) as Row;
        return ok({
          provider: {
            id: provider.uniqid ?? provider_id,
            type: provider.type,
            description: provider.description,
            host: provider.host,
            disabled: provider.disabled,
          },
          events_total: data.count,
          events: data.events ?? [],
          message: (data.events as unknown[] | undefined)?.length ? undefined : data.message,
        });
      }),
  );

  server.registerTool(
    "get_sip_auth_failures",
    {
      title: "SIP login failures and banned IPs",
      description:
        "Signs of SIP password guessing: failed registration attempts per internal number and source IP, " +
        "the IP addresses currently banned by the PBX firewall (Fail2Ban), and the ban settings.",
      inputSchema: {
        extension: z.string().regex(/^[0-9A-Za-z_-]{1,32}$/).optional().describe("Only this internal number"),
      },
      annotations: READ_ONLY,
    },
    ({ extension }) =>
      run(async () => {
        const [banned, settings, numbers] = await Promise.all([
          part(() => client.get<{ items?: Record<string, Row> | Row[]; _meta?: Row }>("/firewall:getBannedIps")),
          part(() => client.get<Row>("/fail2ban")),
          extension
            ? Promise.resolve<Part<string[]>>({ ok: true, value: [extension] })
            : part(async () =>
                (await client.get<Array<{ number: string; type: string }>>("/extensions", { limit: 5000 }))
                  .filter((e) => e.type === "SIP")
                  .map((e) => e.number),
              ),
        ]);
        const tz = banned.ok ? String(banned.value._meta?.server_timezone ?? "") || undefined : undefined;

        const failures = numbers.ok
          ? (
              await mapLimited(numbers.value, 5, async (num) => {
                const stats = await client.get<Record<string, Row> | unknown[]>(
                  `/sip/${encodeURIComponent(num)}:getAuthFailureStats`,
                );
                if (!stats || Array.isArray(stats)) return [];
                return Object.entries(stats).map(([ip, s]) => ({
                  extension: num,
                  ip,
                  attempts: Number(s.count ?? 0),
                  last_attempt: pbxTime(s.last_attempt, tz),
                }));
              })
            )
              .flat()
              .sort((a, b) => b.attempts - a.attempts)
          : { unavailable: numbers.error };

        const items = banned.ok ? banned.value.items ?? {} : {};
        const bannedList = Array.isArray(items)
          ? items
          : Object.entries(items).map(([ip, info]) => {
              const bans = Array.isArray(info.bans) ? (info.bans as Row[]) : [];
              return {
                ip,
                country: info.countryName || info.country || undefined,
                jails: [...new Set(bans.map((b) => b.jail))],
                banned_at: pbxTime(bans[0]?.timeofban, tz),
                banned_until: pbxTime(bans[bans.length - 1]?.timeunban, tz),
              };
            });

        return ok({
          pbx_time_zone: tz,
          failed_logins: failures,
          banned_ips: banned.ok ? bannedList : { unavailable: banned.error },
          protection: value(settings, (s) => ({
            max_attempts: s.maxretry,
            within_sec: s.findtime,
            ban_sec: s.bantime,
            security_mode: s.PBXSecurityMode,
            whitelist: s.whitelist || undefined,
          })),
        });
      }),
  );

  server.registerTool(
    "get_system_health",
    {
      title: "PBX health check",
      description:
        "One-call overview of the PBX: version and available updates, uptime, load, memory, disk space, " +
        "warnings from MikoPBX itself, trunks offline, phones online and banned IPs. Parts the API key cannot read are marked unavailable.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      run(async () => {
        const [release, sysinfo, storage, advice, providers, phones, banned] = await Promise.all([
          part(() => client.get<Row>("/system:checkIfNewReleaseAvailable")),
          part(() => client.get<{ content?: string }>("/sysinfo:getInfo")),
          part(() => client.get<Row[]>("/storage:list")),
          part(() => client.get<{ advice?: Record<string, unknown> }>("/advice")),
          part(() => client.get<Record<string, Record<string, Row>>>("/providers:getStatuses")),
          part(() => client.get<Record<string, Row>>("/sip:getStatuses")),
          part(() => client.get<{ items?: Record<string, unknown> | unknown[] }>("/firewall:getBannedIps")),
        ]);

        const system = sysinfo.ok ? parseSysinfo(sysinfo.value.content ?? "") : undefined;
        const version = (release.ok ? String(release.value.currentVersion ?? "") : "") || String(system?.version ?? "");
        const problems: string[] = [...memoryProblems(system?.memory_mb as Row | undefined)];

        const disks = value(storage, (list) =>
          list.map((d) => {
            const { percent: used, estimated } = diskUsage(d);
            if (used >= 90) {
              problems.push(`Disk ${d.id}${d.mounted ? ` (${d.mounted})` : ""} is ${estimated ? "about " : ""}${used}% full`);
            }
            return {
              disk: d.id,
              mounted_at: d.mounted || undefined,
              used_percent: used,
              used_percent_estimated: estimated || undefined,
              free_mb: Math.round(Number(d.free_space)),
              system_disk: d.sys_disk || undefined,
            };
          }),
        );

        const notices = value(advice, (a) => {
          const out: Array<{ level: string; text: string }> = [];
          for (const [level, list] of Object.entries(a.advice ?? {})) {
            if (!Array.isArray(list) || level === "needUpdate") continue;
            for (const item of list as Row[]) {
              const t = adviceText(String(item.messageTpl ?? ""));
              out.push({ level, text: t });
              if (level === "error") problems.push(t);
            }
          }
          return out;
        });

        const trunks = value(providers, (data) => {
          const all = Object.values(data ?? {}).flatMap((list) => Object.values(list ?? {}));
          const enabled = all.filter((p) => String(p.state ?? "").toUpperCase() !== "OFF");
          const down = enabled.filter((p) => !/^(OK|REGISTERED|REACHABLE|ON)$/i.test(String(p.state ?? "")));
          for (const p of down) problems.push(`Trunk ${p.description ?? p.id} is ${p.stateText ?? p.state}`);
          return {
            total: all.length,
            disabled: all.length - enabled.length,
            not_registered: down.map((p) => ({ id: p.id, description: p.description, state: p.stateText ?? p.state })),
          };
        });

        const phonesOnline = value(phones, (data) => {
          const list = Object.values(data ?? {});
          const online = list.filter(
            (p) => String(p.status ?? "").toLowerCase() === "available" || (Array.isArray(p.devices) && p.devices.length),
          );
          return { total: list.length, online: online.length };
        });

        const bannedCount = value(banned, (b) =>
          Array.isArray(b.items) ? b.items.length : Object.keys(b.items ?? {}).length,
        );

        if (version && !/^\d{4}\.\d+/.test(version)) {
          // Development builds have other version formats; nothing to compare.
        } else if (version && !versionAtLeast(version, MIN_MIKOPBX_VERSION)) {
          problems.push(`MikoPBX ${version} is older than ${MIN_MIKOPBX_VERSION}, which this server needs`);
        }

        const parts = [release, sysinfo, storage, advice, providers, phones, banned];
        const unchecked = parts.filter((p) => !p.ok).length;
        let summary: string;
        if (problems.length) summary = `${problems.length} problem(s) found`;
        else if (unchecked === parts.length) summary = "Nothing could be checked: no health data could be read (see the unavailable parts)";
        else if (unchecked) summary = `No problems found in the parts that could be checked; ${unchecked} of ${parts.length} parts unavailable`;
        else summary = "No problems found";

        return ok({
          summary,
          problems,
          version: version || undefined,
          update: value(release, (r) => ({
            available: r.newVersionAvailable,
            latest: r.latestVersion || undefined,
            last_check: r.lastCheck,
          })),
          system: system ?? { unavailable: sysinfo.ok ? "empty" : sysinfo.error },
          disks,
          notices,
          trunks,
          phones: phonesOnline,
          banned_ips: bannedCount,
        });
      }),
  );
}
