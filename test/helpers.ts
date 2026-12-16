import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MikoPbxClient, type FetchLike } from "../src/client.js";
import type { Config } from "../src/config.js";
import { createServer } from "../src/server.js";

/** Responses recorded from MikoPBX 2026.9.5 (official Docker image, demo data). */
export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8");
}

export interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
  auth?: string;
}

export type Route = (req: Recorded) => { status?: number; body: string } | undefined;

/** Fake fetch that answers from a route function and records every request. */
export function fakeFetch(route: Route): { fetch: FetchLike; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const req: Recorded = {
      method: init.method,
      path: decodeURIComponent(u.pathname).replace("/pbxcore/api/v3", ""),
      query: Object.fromEntries(u.searchParams),
      body: init.body ? JSON.parse(init.body) : undefined,
      auth: init.headers.Authorization,
    };
    requests.push(req);
    const res = route(req);
    if (!res) throw new Error(`No fake route for ${req.method} ${req.path}`);
    return { status: res.status ?? 200, text: async () => res.body };
  };
  return { fetch, requests };
}

export const baseConfig: Config = {
  baseUrl: "https://pbx.test",
  apiKey: "test-api-key",
  enableWrite: false,
  insecureTls: false,
  timeoutMs: 5000,
};

export async function connect(config: Partial<Config>, route: Route) {
  const { fetch, requests } = fakeFetch(route);
  const cfg = { ...baseConfig, ...config };
  const server = createServer(cfg, new MikoPbxClient(cfg, fetch));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as Array<{ type: string; text: string }>;
    const text = content[0]?.text ?? "";
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: Boolean(res.isError), text, json };
  }
  return { client, call, requests };
}

/** Default router: GET paths mapped to recorded fixtures. */
export const fixtures: Route = (req) => {
  if (req.method !== "GET") return undefined;
  const map: Record<string, string> = {
    "/system:ping": '{"result":true,"data":{"pong":true}}',
    "/employees": fixture("employees"),
    "/employees/114": fixture("employee"),
    "/extensions": fixture("extensions"),
    "/cdr": fixture("cdr"),
    "/pbx-status:getActiveCalls": fixture("active-calls"),
    "/providers:getStatuses": fixture("provider-statuses"),
    "/incoming-routes": fixture("incoming-routes"),
    "/call-queues": fixture("call-queues"),
    "/call-queues/QUEUE-F383": fixture("call-queue"),
  };
  const body = map[req.path];
  return body ? { body } : undefined;
};
