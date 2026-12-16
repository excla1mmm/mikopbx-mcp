import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { authorized } from "../src/http.js";

const TOKEN = "secret-token-0123456789abcdef";
const req = (url: string, auth?: string) =>
  ({ url, headers: auth ? { authorization: auth } : {} }) as unknown as IncomingMessage;

describe("HTTP transport auth", () => {
  it("accepts the token as a Bearer header on /mcp", () => {
    expect(authorized(req("/mcp", `Bearer ${TOKEN}`), TOKEN)).toBe(true);
    expect(authorized(req("/mcp", "Bearer wrong"), TOKEN)).toBe(false);
    expect(authorized(req("/mcp"), TOKEN)).toBe(false);
  });

  it("accepts the token as a secret path", () => {
    expect(authorized(req(`/mcp/${TOKEN}`), TOKEN)).toBe(true);
    expect(authorized(req(`/mcp/${TOKEN}?x=1`), TOKEN)).toBe(true);
    expect(authorized(req("/mcp/other"), TOKEN)).toBe(false);
    expect(authorized(req("/other", `Bearer ${TOKEN}`), TOKEN)).toBe(false);
  });
});
