import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { MikoPbxClient } from "./client.js";
import type { Config } from "./config.js";
import { createServer } from "./server.js";

/**
 * Optional Streamable HTTP transport, for clients that cannot start a local
 * process (ChatGPT developer mode, remote Claude/Cursor setups).
 *
 * A token is mandatory. It is accepted as "Authorization: Bearer <token>" or,
 * for clients that only support "no authentication" (ChatGPT), as a secret
 * path: /mcp/<token>. Put the server behind HTTPS (reverse proxy or tunnel).
 */
export interface HttpOptions {
  port: number;
  host: string;
  token: string;
}

const MAX_BODY = 1024 * 1024;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function authorized(req: IncomingMessage, token: string): boolean {
  const path = (req.url ?? "").split("?")[0];
  const header = req.headers.authorization ?? "";
  if (path === "/mcp" && header.startsWith("Bearer ")) return safeEqual(header.slice(7).trim(), token);
  if (path.startsWith("/mcp/")) return safeEqual(decodeURIComponent(path.slice(5)), token);
  return false;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("Request body too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

export function startHttp(config: Config, options: HttpOptions): Server {
  // One PBX client (and its login token) is shared by all requests.
  const pbx = new MikoPbxClient(config);

  const http = createHttpServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    if (!(path === "/mcp" || path.startsWith("/mcp/"))) {
      res.writeHead(404).end();
      return;
    }
    if (!authorized(req, options.token)) {
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"unauthorized"}');
      return;
    }
    if (req.method !== "POST") {
      // Stateless server: no SSE stream for server-initiated messages.
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    try {
      const body = await readBody(req);
      const server = createServer(config, pbx);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(400, { "Content-Type": "application/json" }).end(
          JSON.stringify({ error: (err as Error).message }),
        );
      }
    }
  });
  http.listen(options.port, options.host);
  return http;
}
