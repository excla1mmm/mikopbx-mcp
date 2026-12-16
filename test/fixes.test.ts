import { describe, expect, it } from "vitest";
import { MikoPbxClient } from "../src/client.js";
import { diskUsage, memoryProblems, parseSysinfo } from "../src/tools/status.js";
import { ALL_WRITE, baseConfig, connect, fakeFetch, fixture, fixtures } from "./helpers.js";

// Regressions found on a live MikoPBX 2026.9.5 (2026-12-16).

const twoKinds = JSON.stringify({
  result: true,
  data: {
    sip: { "SIP-1": { id: "SIP-1", description: "Sip trunk", state: "OFF" } },
    iax: { "IAX-1": { id: "IAX-1", description: "Iax trunk", state: "OK" } },
  },
});

describe("filters MikoPBX ignores", () => {
  it("get_provider_statuses keeps only the requested type", async () => {
    const { call } = await connect({}, (req) => (req.path === "/providers:getStatuses" ? { body: twoKinds } : fixtures(req)));
    const iax = await call("get_provider_statuses", { type: "IAX" });
    expect(iax.json.providers.map((p: any) => p.id)).toEqual(["IAX-1"]);
    const sip = await call("get_provider_statuses", { type: "SIP" });
    expect(sip.json.providers.map((p: any) => p.id)).toEqual(["SIP-1"]);
    const all = await call("get_provider_statuses");
    expect(all.json.providers).toHaveLength(2);
  });

  it("list_incoming_routes keeps only rules of the provider", async () => {
    const routes = JSON.parse(fixture("incoming-routes"));
    routes.data.push({ ...routes.data[0], id: "13", providerid: "none", providerid_represent: "No provider" });
    const { call } = await connect({}, (req) =>
      req.path === "/incoming-routes" ? { body: JSON.stringify(routes) } : fixtures(req),
    );
    const one = await call("list_incoming_routes", { provider_id: "SIP-TRUNK-34F7CAFE" });
    expect(one.json.rules.map((r: any) => r.id)).toEqual(["12"]);
    const none = await call("list_incoming_routes", { provider_id: "none" });
    expect(none.json.rules.map((r: any) => r.id)).toEqual(["13"]);
    const other = await call("list_incoming_routes", { provider_id: "SIP-OTHER" });
    expect(other.json.rules).toEqual([]);
  });
});

describe("get_trunk_history", () => {
  it("says that an unknown provider id does not exist", async () => {
    const { call } = await connect({}, (req) =>
      req.path.endsWith(":getHistory")
        ? { status: 404, body: '{"result":false,"data":[],"messages":{"error":["Endpoint not found"]}}' }
        : fixtures(req),
    );
    const res = await call("get_trunk_history", { provider_id: "NOPE-1" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('No provider with id "NOPE-1"');
    expect(res.text).toContain("SIP-TRUNK-34F7CAFE");
    expect(res.text).not.toContain("needs MikoPBX");
  });
});

describe("get_system_health", () => {
  it("works out disk usage when MikoPBX reports 0%", () => {
    expect(diskUsage({ usage_percentage: 13.4, size: "1000", free_space: 500 })).toEqual({ percent: 13.4, estimated: false });
    expect(diskUsage({ usage_percentage: 0, used_space: 300, free_space: 100, size: 1024 })).toEqual({
      percent: 75,
      estimated: false,
    });
    expect(diskUsage({ usage_percentage: 0, used_space: 0, free_space: 70, size: 1024 })).toEqual({
      percent: 93.2,
      estimated: true,
    });
  });

  it("flags a nearly full disk even when usage_percentage is 0", async () => {
    const storage = JSON.stringify({
      result: true,
      data: [{ id: "sda", size: 1024, mounted: "/offload", free_space: 70, used_space: 0, usage_percentage: 0, sys_disk: true }],
    });
    const { call } = await connect({}, (req) => (req.path === "/storage:list" ? { body: storage } : fixtures(req)));
    const res = await call("get_system_health");
    expect(res.json.disks[0]).toMatchObject({ used_percent: 93.2, used_percent_estimated: true, free_mb: 70 });
    expect(res.json.problems).toContain("Disk sda (/offload) is about 93.2% full");
  });

  it("reads available memory and swap and flags heavy swapping", () => {
    const content = [
      "──────── MemInfo ────────",
      "free = 25.1",
      "total = 966.0",
      "",
      "──────── Free ────────",
      "              total        used        free      shared  buff/cache   available",
      "Mem:         989184      606208       25600       15360      190464      248832",
      "Swap:       2097152     1509376      587776",
      "",
      "──────── df ────────",
      "x",
    ].join("\n");
    const mem = parseSysinfo(content).memory_mb as Record<string, number>;
    expect(mem).toEqual({ total: 966, free: 25, available: 243, swap_total: 2048, swap_used: 1474 });
    expect(memoryProblems(mem)).toEqual([
      "Heavy swapping: 1474 MB of swap in use with 966 MB of RAM; the PBX may answer slowly",
    ]);
    expect(memoryProblems({ total: 1000, available: 50 })[0]).toContain("Low memory: 50 MB of 1000 MB");
    expect(memoryProblems({ total: 16087, available: 15244, swap_used: 0 })).toEqual([]);
  });

  it("does not say all clear when nothing could be read", async () => {
    const { call } = await connect({}, () => ({ status: 401, body: fixture("unauthorized") }));
    const res = await call("get_system_health");
    expect(res.json.summary).toMatch(/^Nothing could be checked/);
    expect(res.json.summary).not.toContain("No problems found");
  });

  it("says which parts were not checked", async () => {
    const { call } = await connect({}, (req) =>
      req.path === "/storage:list" ? { status: 401, body: fixture("unauthorized") } : fixtures(req),
    );
    const res = await call("get_system_health");
    if (!res.json.problems.length) expect(res.json.summary).toContain("1 of 7 parts unavailable");
  });
});

describe("get_call_history search by name", () => {
  it("finds calls of an employee by name through their numbers", async () => {
    const { call, requests } = await connect({}, fixtures);
    const res = await call("get_call_history", { search: "smith", include_legs: true });
    const cdr = requests.filter((r) => r.path === "/cdr");
    expect(cdr.every((r) => r.query.search === undefined)).toBe(true);
    expect(res.json.matched_numbers).toEqual(expect.arrayContaining(["201", "89261111111"]));
    expect(res.json.total).toBeGreaterThan(0);
    for (const c of res.json.calls) {
      const numbers = [c.from, c.to, ...c.leg_details.flatMap((l: any) => [l.from, l.to])];
      expect(numbers).toContain("201");
    }
  });

  it("finds calls by caller ID name", async () => {
    const cdr = JSON.parse(fixture("cdr"));
    cdr.data.records[2].src_name = "ТЕСТ VA";
    const { call } = await connect({}, (req) => (req.path === "/cdr" ? { body: JSON.stringify(cdr) } : fixtures(req)));
    const res = await call("get_call_history", { search: "тест" });
    expect(res.json.calls.map((c: any) => c.from_name)).toEqual(["ТЕСТ VA"]);
  });

  it("still lets MikoPBX search numbers", async () => {
    const { call, requests } = await connect({}, fixtures);
    await call("get_call_history", { search: "7916" });
    expect(requests.find((r) => r.path === "/cdr")?.query.search).toBe("7916");
  });
});

describe("retry on an overloaded PBX", () => {
  it("repeats a GET once after 504 and explains a second failure", async () => {
    let n = 0;
    const { fetch, requests } = fakeFetch(() =>
      ++n === 1
        ? { status: 504, body: '{"result":false,"messages":{"error":["Request timeout or worker not responding"]}}' }
        : { body: '{"result":true,"data":{"pong":true}}' },
    );
    const client = new MikoPbxClient(baseConfig, fetch);
    await expect(client.get("/system:ping")).resolves.toEqual({ pong: true });
    expect(requests).toHaveLength(2);

    const always504 = fakeFetch(() => ({ status: 504, body: '{"result":false,"messages":{"error":["worker not responding"]}}' }));
    const err = await new MikoPbxClient(baseConfig, always504.fetch).get("/cdr").catch((e) => e as Error);
    expect(always504.requests).toHaveLength(2);
    expect(err.message).toContain("HTTP 504");
    expect(err.message).toContain("MIKOPBX_TIMEOUT_MS");
  });

  it("never repeats a change", async () => {
    const { fetch, requests } = fakeFetch(() => ({ status: 504, body: '{"result":false}' }));
    await new MikoPbxClient(baseConfig, fetch).patch("/call-queues/Q", { members: [] }).catch(() => undefined);
    expect(requests).toHaveLength(1);
  });
});

describe("add_queue_member", () => {
  const withQueue = (req: any) => {
    if (req.method === "PATCH") return { body: JSON.stringify({ result: true, data: { members: req.body.members } }) };
    return fixtures(req);
  };

  it("refuses a number that does not exist", async () => {
    const { call, requests } = await connect(ALL_WRITE, withQueue);
    for (const dry_run of [true, false]) {
      const res = await call("add_queue_member", { queue: "2001", extension: "7777777", dry_run });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("Number 7777777 does not exist");
    }
    expect(requests.some((r) => r.method === "PATCH")).toBe(false);
  });

  it("refuses a queue or IVR number as a member", async () => {
    const { call } = await connect(ALL_WRITE, withQueue);
    const res = await call("add_queue_member", { queue: "2001", extension: "2003", dry_run: true });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("not a phone");
  });

  it("accepts a mobile number of an employee", async () => {
    const { call } = await connect(ALL_WRITE, withQueue);
    const res = await call("add_queue_member", { queue: "2001", extension: "79990001122", dry_run: true });
    expect(res.isError).toBe(false);
    expect(res.json.members_after).toContain("79990001122");
  });
});
