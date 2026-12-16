import { describe, expect, it } from "vitest";
import { ALL_WRITE, connect, fixture, fixtures } from "./helpers.js";

describe("tool registration", () => {
  it("registers only read tools by default", async () => {
    const { client } = await connect({}, fixtures);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("get_missed_calls");
    expect(names).not.toContain("create_employee");
    for (const tool of (await client.listTools()).tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    }
  });

  it("registers write tools only with MIKOPBX_ENABLE_WRITE", async () => {
    const { client } = await connect(ALL_WRITE, fixtures);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["create_employee", "add_queue_member", "remove_queue_member", "set_incoming_route_destination"]),
    );
  });
});

describe("read tools", () => {
  it("check_connection reports auth mode and write flag", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("check_connection");
    expect(res.json).toMatchObject({
      reachable: true,
      authenticated: true,
      auth_mode: "api-key",
      pbx_version: "2026.9.5",
      pbx_version_supported: true,
      write_tools_enabled: [],
    });
    expect(res.json.permissions.not_readable).toEqual([]);
  });

  it("sends the API key as a Bearer token", async () => {
    const { call, requests } = await connect({}, fixtures);
    await call("list_employees", { search: "Smith" });
    expect(requests[0].auth).toBe("Bearer test-api-key");
    expect(requests[0].query).toMatchObject({ search: "Smith", limit: "100" });
  });

  it("list_employees drops avatars", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("list_employees");
    expect(res.json.total).toBeGreaterThan(0);
    expect(res.json.employees[0]).not.toHaveProperty("avatar");
  });

  it("get_employee never returns the SIP password", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_employee", { id: 114 });
    expect(res.text).not.toContain("Fake-Secret-For-Tests-1");
    expect(res.json.sip_secret).toBe("[hidden]");
    expect(res.json.user_username).toBe("Ivan Petrov");
  });

  it("list_extensions filters by type on the server side", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("list_extensions", { type: "IVR" });
    expect(res.json.extensions).toEqual([{ number: "2003", type: "IVR MENU", name: "Main voice menu" }]);
  });

  it("get_call_history normalises dates and sorts newest first", async () => {
    const { call, requests } = await connect({}, fixtures);
    const res = await call("get_call_history", { date_from: "2026-12-14T08:30", date_to: "2026-12-15" });
    expect(requests[0].query).toMatchObject({
      dateFrom: "2026-12-14 08:30:00",
      dateTo: "2026-12-15",
      sort: "start",
      order: "DESC",
    });
    expect(res.json.calls[0]).toHaveProperty("status");
    expect(res.json.calls[0]).not.toHaveProperty("leg_details");
  });

  it("get_call_history rejects dates with a timezone", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_call_history", { date_from: "2026-12-14T08:30:00+03:00" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("without a timezone");
  });

  it("get_missed_calls finds unanswered external calls and callbacks", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_missed_calls", { date_from: "2026-12-01", date_to: "2026-12-16" });
    expect(res.json.missed_count).toBe(2);
    expect(res.json.not_called_back).toBe(1);
    const byNumber = Object.fromEntries(res.json.by_caller.map((c: any) => [c.number, c.called_back]));
    // 79161234567 was called back as "+7 (916) 123-45-67" by extension 202.
    expect(byNumber).toEqual({ "79161234567": true, "79035550000": false });
  });

  it("get_active_calls counts calls in progress", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_active_calls");
    expect(res.json.active_calls).toBe(1);
  });

  it("get_provider_statuses flattens SIP and IAX lists", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("get_provider_statuses");
    expect(res.json.providers[0]).toMatchObject({ id: "SIP-TRUNK-34F7CAFE", kind: "sip", state: "OFF" });
  });

  it("list_incoming_routes turns HTML into plain text", async () => {
    const { call } = await connect({}, fixtures);
    const res = await call("list_incoming_routes");
    expect(res.text).not.toMatch(/<\/?(b|i|span)\b/);
    expect(res.json.rules[0].destination_name).toBe("IVR menu: Main voice menu <2003>");
  });

  it("explains a missing API key right", async () => {
    const { call } = await connect({}, (req) =>
      req.path === "/call-queues" ? { status: 401, body: fixture("unauthorized") } : fixtures(req),
    );
    const res = await call("list_call_queues");
    expect(res.isError).toBe(true);
    expect(res.text).toContain('allow "/api/v3/call-queues"');
  });
});

describe("login mode", () => {
  it("logs in, then logs in again when the token is rejected", async () => {
    let logins = 0;
    let rejectOnce = true;
    const { call, requests } = await connect(
      { apiKey: undefined, login: "admin", password: "pw" },
      (req) => {
        if (req.path === "/auth:login") {
          logins += 1;
          return { body: JSON.stringify({ result: true, data: { accessToken: `jwt-${logins}`, expiresIn: 900 } }) };
        }
        if (req.path === "/employees" && rejectOnce) {
          rejectOnce = false;
          return { status: 401, body: fixture("unauthorized") };
        }
        return fixtures(req);
      },
    );
    const res = await call("list_employees");
    expect(res.isError).toBe(false);
    expect(logins).toBe(2);
    expect(requests.find((r) => r.path === "/auth:login")?.body).toEqual({ login: "admin", password: "pw" });
    expect(requests.at(-1)?.auth).toBe("Bearer jwt-2");
  });

  it("reports a wrong password", async () => {
    const { call } = await connect({ apiKey: undefined, login: "admin", password: "bad" }, (req) =>
      req.path === "/auth:login"
        ? { status: 401, body: JSON.stringify({ result: false, data: [], messages: { error: ["Invalid login"] } }) }
        : fixtures(req),
    );
    const res = await call("list_employees");
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Login to MikoPBX failed");
  });
});

describe("write tools", () => {
  it("create_employee generates a SIP password and does not return it", async () => {
    const { call, requests } = await connect(ALL_WRITE, (req) =>
      req.method === "POST" && req.path === "/employees"
        ? { status: 201, body: fixture("employee") }
        : fixtures(req),
    );
    const res = await call("create_employee", { number: "206", name: "Ivan Petrov" });
    const body = requests.find((r) => r.method === "POST")?.body as Record<string, string>;
    expect(body).toMatchObject({ number: "206", user_username: "Ivan Petrov" });
    expect(body.sip_secret.length).toBeGreaterThanOrEqual(24);
    expect(res.text).not.toContain(body.sip_secret);
    expect(res.text).not.toContain("Fake-Secret-For-Tests-1");
    expect(res.json).toMatchObject({ created: true });
  });

  it("add_queue_member keeps existing members", async () => {
    const queue = JSON.parse(fixture("call-queue"));
    queue.data.members = [{ extension: "201", priority: 0 }];
    const { call, requests } = await connect(ALL_WRITE, (req) => {
      if (req.method === "GET" && req.path === "/call-queues/QUEUE-F383") return { body: JSON.stringify(queue) };
      if (req.method === "PATCH") return { body: JSON.stringify({ result: true, data: { members: req.body && (req.body as any).members } }) };
      return fixtures(req);
    });
    const res = await call("add_queue_member", { queue: "2001", extension: "205" });
    const patch = requests.find((r) => r.method === "PATCH");
    expect(patch?.path).toBe("/call-queues/QUEUE-F383");
    expect(patch?.body).toEqual({
      members: [
        { extension: "201", priority: 0 },
        { extension: "205", priority: 1 },
      ],
    });
    expect(res.json).toMatchObject({ changed: true, members: ["201", "205"] });
  });

  it("add_queue_member does nothing when the member is already there", async () => {
    const queue = JSON.parse(fixture("call-queue"));
    queue.data.members = [{ extension: "205", priority: 0 }];
    const { call, requests } = await connect(ALL_WRITE, (req) =>
      req.path === "/call-queues/QUEUE-F383" ? { body: JSON.stringify(queue) } : fixtures(req),
    );
    const res = await call("add_queue_member", { queue: "2001", extension: "205" });
    expect(res.json.changed).toBe(false);
    expect(requests.some((r) => r.method === "PATCH")).toBe(false);
  });

  it("set_incoming_route_destination patches only the destination and timeout", async () => {
    const route = { result: true, data: { id: "12", extension: "2003", timeout: 50 } };
    const { call, requests } = await connect(ALL_WRITE, (req) => {
      if (req.path === "/incoming-routes/12" && req.method === "GET") return { body: JSON.stringify(route) };
      if (req.path === "/incoming-routes/12" && req.method === "PATCH")
        return { body: JSON.stringify({ result: true, data: { id: "12", extension: "2001", timeout: 30 } }) };
      return fixtures(req);
    });
    const res = await call("set_incoming_route_destination", { rule_id: 12, destination: "2001", timeout_sec: 30 });
    expect(requests.find((r) => r.method === "PATCH")?.body).toEqual({ extension: "2001", timeout: 30 });
    expect(res.json.before).toEqual({ destination: "2003", timeout_sec: 50 });
    expect(res.json.after).toMatchObject({ destination: "2001", timeout_sec: 30 });
  });
});
