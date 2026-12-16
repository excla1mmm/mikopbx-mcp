import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AuditLog } from "../src/audit.js";
import { adviceText, parseSysinfo, pbxTime, versionAtLeast } from "../src/tools/status.js";
import { fitResponse } from "../src/util.js";
import { SERVER_VERSION } from "../src/version.js";
import { ALL_WRITE, connect, fixture, fixtures } from "./helpers.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

describe("version and limits", () => {
  it("takes the version from package.json", () => {
    expect(SERVER_VERSION).toBe(pkg.version);
  });

  it("compares MikoPBX versions", () => {
    expect(versionAtLeast("2026.9.5", "2026.1")).toBe(true);
    expect(versionAtLeast("2025.1.158", "2026.1")).toBe(false);
    expect(versionAtLeast("2026.1", "2026.1")).toBe(true);
  });

  it("cuts long lists and says so", () => {
    const value = { total: 3000, calls: Array.from({ length: 3000 }, (_, i) => ({ id: i, from: "79161234567" })) };
    const text = fitResponse(value, 5000);
    expect(text.length).toBeLessThanOrEqual(5000);
    const out = JSON.parse(text);
    expect(out.total).toBe(3000);
    expect(out._truncated.lists.calls.total).toBe(3000);
    expect(out.calls.length).toBe(out._truncated.lists.calls.shown);
    expect(value.calls.length).toBe(3000);
  });

  it("cuts nested lists too", () => {
    const value = { a: { rows: Array.from({ length: 500 }, (_, i) => `row ${i}`) } };
    const out = JSON.parse(fitResponse(value, 2000));
    expect(out._truncated.lists["a.rows"].total).toBe(500);
    expect(value.a.rows.length).toBe(500);
  });

  it("returns short responses unchanged", () => {
    expect(fitResponse({ a: 1 }, 100)).toBe('{"a":1}');
  });

  it("explains a 404 from an old PBX", async () => {
    const { call } = await connect({}, () => ({
      status: 404,
      body: '{"result":false,"data":[],"messages":{"error":["Endpoint not found"]}}',
    }));
    const res = await call("list_outbound_routes");
    expect(res.isError).toBe(true);
    expect(res.text).toContain("needs MikoPBX 2026.1 or later");
  });
});

describe("routing tools", () => {
  it("list_ivr_menus shows options with destinations", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("list_ivr_menus");
    const menu = res.json.ivr_menus[0];
    expect(menu).toMatchObject({ number: "2003", name: "Main voice menu", on_timeout: "201", allow_dialing_any_extension: true });
    expect(menu.options).toEqual([
      { digits: "1", destination: "2001", destination_name: "Queue: Sales office <2001>" },
      { digits: "2", destination: "2002", destination_name: "Queue: Technical Support Department <2002>" },
    ]);
    expect(res.text).not.toContain("<i class");
  });

  it("list_outbound_routes shows the pattern and provider", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("list_outbound_routes");
    expect(res.json.routes[0]).toMatchObject({
      number_begins_with: "(7|8)",
      digits_after_prefix: 10,
      provider_id: "SIP-TRUNK-34F7CAFE",
      provider_disabled: true,
    });
  });

  it("get_work_schedule describes weekly rules and hides past holidays", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_work_schedule");
    expect(res.json.rules_total).toBe(5);
    expect(res.json.hidden_past_rules).toBe(2);
    expect(res.json.rules[0]).toMatchObject({
      weekdays: "Monday - Friday",
      time: "0:00 - 9:00",
      action: "play a message and hang up",
      applies_to: "all incoming routes",
    });
    const all = await call("get_work_schedule", { include_past: true });
    expect(all.json.rules.find((r: any) => r.name === "New Year's holidays").dates).toBe("2019-01-01 - 2019-01-08");
  });
});

describe("status tools", () => {
  it("get_online_phones counts phones", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_online_phones");
    expect(res.json.online).toBe(0);
    expect(res.json.offline).toBe(5);
  });

  it("get_sip_auth_failures lists attempts by IP, most first", async () => {
    const banned = JSON.parse(fixture("banned-ips"));
    banned.data.items = {
      "203.0.113.45": {
        country: "XX",
        countryName: "Example",
        bans: [{ jail: "asterisk_v2", timeofban: 1797390000, timeunban: 1797400800 }],
      },
    };
    const { call } = await connect({}, (req) =>
      req.path === "/firewall:getBannedIps" ? { body: JSON.stringify(banned) } : fixtures(req),
    );
    const res = await call("get_sip_auth_failures");
    expect(res.json.failed_logins[0]).toMatchObject({ extension: "202", ip: "203.0.113.45", attempts: 37 });
    expect(res.json.failed_logins).toHaveLength(2);
    expect(res.json.banned_ips[0]).toMatchObject({ ip: "203.0.113.45", jails: ["asterisk_v2"], banned_at: "2026-12-16 06:00:00" });
    expect(res.json.protection).toMatchObject({ max_attempts: 20, ban_sec: 10800 });
  });

  it("get_system_health sums up problems and marks denied parts", async () => {
    const { call } = await connect({}, (req) =>
      req.path === "/storage:list" ? { status: 401, body: fixture("unauthorized") } : fixtures(req),
    );
    const res = await call("get_system_health");
    expect(res.json.version).toBe("2026.9.5");
    expect(res.json.disks).toEqual({ unavailable: "no access for this API key" });
    expect(res.json.problems).toContain("You use default web password");
    expect(res.json.trunks).toMatchObject({ total: 1, disabled: 1, not_registered: [] });
    expect(res.json.system.memory_mb.total).toBeGreaterThan(0);
    expect(res.text).not.toContain("172.17.");
  });

  it("parses the sysinfo report", () => {
    const info = parseSysinfo(JSON.parse(fixture("sysinfo")).data.content);
    expect(info).toMatchObject({ version: "2026.9.5", machine: "Docker" });
    expect(info.load_average).toBeDefined();
    expect(adviceText("adv_ProblemWithInternetConnection")).toBe("Problem with internet connection");
    expect(pbxTime(1797390000, "Europe/Moscow")).toBe("2026-12-16 06:00:00");
  });

  it("get_trunk_history reports the provider", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_trunk_history", { provider_id: "SIP-TRUNK-34F7CAFE" });
    expect(res.json.provider).toMatchObject({ id: "SIP-TRUNK-34F7CAFE", disabled: true });
    expect(res.json.events).toEqual([]);
  });
});

describe("check_connection permissions", () => {
  it("lists paths the key cannot read and the tools they break", async () => {
    const denied = new Set(["/call-queues", "/sysinfo:getInfo"]);
    const { call } = await connect({}, (req) =>
      denied.has(req.path) ? { status: 401, body: fixture("unauthorized") } : fixtures(req),
    );
    const res = await call("check_connection");
    expect(res.json.permissions.not_readable).toEqual([
      { path: "/api/v3/call-queues", tools_affected: ["list_call_queues"] },
      { path: "/api/v3/sysinfo", tools_affected: ["get_system_health"] },
    ]);
    expect(res.json.how_to_fix).toContain("System -> API keys");
  });
});

describe("recordings", () => {
  it("get_call_recording is off by default", async () => {
    const { client } = await connect({}, fixtures);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("get_call_recording");
  });

  it("returns absolute links when MIKOPBX_ALLOW_RECORDINGS is on", async () => {
    const { call } = await connect({ allowRecordings: true }, fixtures);
    const res = await call("get_call_recording", { linkedid: "mikopbx-1797300000.1" });
    expect(res.json.recordings).toHaveLength(1);
    expect(res.json.recordings[0].listen_url).toMatch(/^https:\/\/pbx\.test\/pbxcore\/api\/v3\/cdr:playback\?token=/);
    expect(res.text).not.toContain("/storage/usbdisk1");
  });

  it("call history never exposes recording links", async () => {
    const { call } = await connect({}, (req) =>
      req.path === "/cdr" ? { body: fixture("cdr-recorded") } : fixtures(req),
    );
    const res = await call("get_call_history", { include_legs: true });
    expect(res.json.calls[0].has_recording).toBe(true);
    expect(res.text).not.toContain("token=");
  });
});

describe("prompts", () => {
  it("offers the three scenarios", async () => {
    const { client } = await connect({}, fixtures);
    const names = (await client.listPrompts()).prompts.map((p) => p.name);
    expect(names).toEqual(["missed_calls_report", "pbx_health_check", "call_route"]);
    const prompt = await client.getPrompt({ name: "missed_calls_report", arguments: { date: "2026-12-01..2026-12-07" } });
    expect((prompt.messages[0]!.content as { text: string }).text).toContain("from 2026-12-01 to 2026-12-07");
  });
});

describe("write safety", () => {
  it("registers only the areas that are enabled", async () => {
    const { client } = await connect({ writeAreas: new Set(["queues"] as const) }, fixtures);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("add_queue_member");
    expect(names).not.toContain("create_employee");
    expect(names).not.toContain("set_incoming_route_destination");
  });

  it("dry_run changes nothing and shows the plan", async () => {
    const { call, requests, changes } = await connect(ALL_WRITE, fixtures);
    const res = await call("add_queue_member", { queue: "2001", extension: "203", dry_run: true });
    expect(res.json).toMatchObject({ dry_run: true, members_after: expect.arrayContaining(["203"]) });
    const route = await call("set_incoming_route_destination", { rule_id: 12, destination: "2001", dry_run: true });
    expect(route.json).toMatchObject({ dry_run: true, after: { destination: "2001" } });
    const emp = await call("create_employee", { number: "299", name: "Test", dry_run: true });
    expect(emp.json).toMatchObject({ dry_run: true, number_is_free: true });
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("refuses a number that is taken or a destination that does not exist", async () => {
    const { call } = await connect(ALL_WRITE, fixtures);
    expect((await call("create_employee", { number: "201", name: "Dup" })).text).toContain("already used");
    expect((await call("set_incoming_route_destination", { rule_id: 12, destination: "9999" })).text).toContain(
      "does not exist",
    );
  });

  it("writes every change to the change log file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mikopbx-audit-"));
    const file = join(dir, "changes.jsonl");
    const lines: string[] = [];
    const audit = new AuditLog(file, (l) => lines.push(l));
    await audit.record({ tool: "add_queue_member", target: "queue 2001", before: ["201"], after: ["201", "203"], result: "changed" });
    const saved = JSON.parse(readFileSync(file, "utf8").trim());
    expect(saved).toMatchObject({ tool: "add_queue_member", result: "changed", after: ["201", "203"] });
    expect(lines[0]).toContain("add_queue_member");
  });

  it("logs real changes", async () => {
    const queue = JSON.parse(fixture("call-queue"));
    queue.data.members = [{ extension: "201", priority: 0 }];
    const { call, changes } = await connect(ALL_WRITE, (req) => {
      if (req.method === "GET" && req.path === "/call-queues/QUEUE-F383") return { body: JSON.stringify(queue) };
      if (req.method === "PATCH") return { body: JSON.stringify({ result: true, data: { members: (req.body as any).members } }) };
      return fixtures(req);
    });
    await call("add_queue_member", { queue: "2001", extension: "203" });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toContain('"result":"changed"');
  });
});
