# mikopbx-mcp

MCP server for [MikoPBX](https://github.com/mikopbx/Core), the open-source PBX built on Asterisk.
It lets Claude, Cursor, ChatGPT and other MCP clients answer questions about your phone system:

- "Who called us yesterday and didn't get through? Did we call them back?"
- "Show calls of extension 201 this week."
- "Is the SIP trunk online? Who is on the phone right now?"
- "Where do inbound calls on our main number go?"

It talks to the MikoPBX REST API v3 (`/pbxcore/api/v3`). It is **read-only by default**.

> Status: MVP (0.1.0). Tested against MikoPBX 2026.9.5 (official Docker image).

[Русская версия](README.ru.md)

## Tools

| Tool | What it does | API used |
|---|---|---|
| `check_connection` | Checks the PBX is reachable and the credentials work | `system:ping`, `employees` |
| `list_employees` | Employees with internal number, mobile, e-mail | `GET employees` |
| `get_employee` | One employee's card (SIP password hidden) | `GET employees/{id}` |
| `list_extensions` | All numbers: phones, queues, IVR, conferences, parking | `GET extensions` |
| `get_call_history` | Calls for a period with filters (number, status, name search) | `GET cdr` |
| `get_missed_calls` | Unanswered calls, per-caller summary, "called back?" flag | `GET cdr`, `GET extensions` |
| `get_active_calls` | Calls in progress | `GET pbx-status:getActiveCalls` |
| `get_provider_statuses` | SIP/IAX trunk registration state and RTT | `GET providers:getStatuses` |
| `list_incoming_routes` | Inbound routing rules as plain text | `GET incoming-routes` |
| `list_call_queues` | Queues with strategy and members | `GET call-queues` |
| `get_call_stats_by_provider` | Calls and talk time per trunk and direction | `GET cdr:getStatsByProvider` |

Write tools, registered **only** when `MIKOPBX_ENABLE_WRITE=true`:

| Tool | What it does |
|---|---|
| `create_employee` | New employee with a SIP number; a strong SIP password is generated and not shown to the model |
| `add_queue_member` / `remove_queue_member` | Change queue membership |
| `set_incoming_route_destination` | Point an inbound rule to another extension/queue/IVR, optionally change timeout |

## Security model

1. **Use a dedicated API key with only the paths you need.** In the MikoPBX web interface open
   *System → API keys*, create a key without full permissions and allow these paths with `read`:

   ```
   /api/v3/employees
   /api/v3/extensions
   /api/v3/cdr
   /api/v3/pbx-status
   /api/v3/providers
   /api/v3/incoming-routes
   /api/v3/call-queues
   ```

   For write tools, give `write` only on `/api/v3/employees`, `/api/v3/call-queues`, `/api/v3/incoming-routes`.
   MikoPBX enforces these rights itself; a call outside them fails with a clear message.
2. **Write tools are off** unless `MIKOPBX_ENABLE_WRITE=true`. Clients also ask you before each tool call.
3. **Secrets never reach the model.** Fields such as `sip_secret`, passwords and keys are replaced with `[hidden]`.
4. **Do not run this server on the PBX itself.** MikoPBX skips authentication *and* API-key rights for requests
   from `127.0.0.1`, so the key's limits would not apply. Run it on your workstation or another host.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `MIKOPBX_URL` | yes | PBX web address, e.g. `https://pbx.example.com` |
| `MIKOPBX_API_KEY` | one of | API key (recommended) |
| `MIKOPBX_LOGIN` + `MIKOPBX_PASSWORD` | one of | Web admin login instead of a key (full rights; for testing) |
| `MIKOPBX_ENABLE_WRITE` | no | `true` to register write tools |
| `MIKOPBX_INSECURE_TLS` | no | `true` to accept the PBX's self-signed certificate (trusted networks only) |
| `MIKOPBX_CA_CERT` | no | Path to a PEM certificate to trust instead |
| `MIKOPBX_TIMEOUT_MS` | no | Request timeout, default 30000 |
| `MCP_HTTP_PORT`, `MCP_HTTP_TOKEN`, `MCP_HTTP_HOST` | no | Run as an HTTP server instead of stdio (see ChatGPT) |

Times in call records are the PBX's local time. Dates are passed as `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`.

## Install

Requires Node.js 22.19+. Until the package is published to npm, build from source:

```bash
git clone <this repository> mikopbx-mcp
cd mikopbx-mcp
npm ci && npm run build
# dist/index.js is the server
```

Or build the Docker image:

```bash
docker build -t mikopbx-mcp .
```

After publishing, `npx -y mikopbx-mcp` will work without cloning.

## Client setup

### Claude Desktop

`claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "mikopbx": {
      "command": "node",
      "args": ["/path/to/mikopbx-mcp/dist/index.js"],
      "env": {
        "MIKOPBX_URL": "https://pbx.example.com",
        "MIKOPBX_API_KEY": "your-api-key",
        "MIKOPBX_INSECURE_TLS": "true"
      }
    }
  }
}
```

With npm: `"command": "npx", "args": ["-y", "mikopbx-mcp"]`. With Docker:
`"command": "docker", "args": ["run", "-i", "--rm", "-e", "MIKOPBX_URL", "-e", "MIKOPBX_API_KEY", "-e", "MIKOPBX_INSECURE_TLS", "mikopbx-mcp"]`
(the values come from the `env` block).

### Claude Code

```bash
claude mcp add --transport stdio \
  --env MIKOPBX_URL=https://pbx.example.com \
  --env MIKOPBX_API_KEY=your-api-key \
  --env MIKOPBX_INSECURE_TLS=true \
  mikopbx -- node /path/to/mikopbx-mcp/dist/index.js
```

### Cursor

`~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project) takes the same `mcpServers` block as Claude Desktop.

### ChatGPT (developer mode)

ChatGPT connects to remote MCP servers over HTTP and supports OAuth or "No authentication".
Run the server in HTTP mode behind HTTPS (reverse proxy or tunnel):

```bash
MIKOPBX_URL=https://pbx.example.com MIKOPBX_API_KEY=... \
MCP_HTTP_PORT=3000 MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_TOKEN=$(openssl rand -hex 24) \
node dist/index.js
```

In ChatGPT add a connector with URL `https://your-host/mcp/<MCP_HTTP_TOKEN>` and *No authentication*:
the token in the path is the secret, so treat the URL like a password and use a read-only API key.
Other HTTP clients can send `Authorization: Bearer <token>` to `https://your-host/mcp` instead.
`GET /health` answers `ok` for monitoring.

## Development

```bash
npm ci
npm test          # unit tests with responses recorded from MikoPBX 2026.9.5
npm run build
MIKOPBX_URL=... MIKOPBX_API_KEY=... MIKOPBX_INSECURE_TLS=true node scripts/smoke.mjs   # live check of every tool
```

To get a test PBX: `docker run -d --name mikopbx -e ID_WWW_USER=1000 -e ID_WWW_GROUP=1000 -e WEB_ADMIN_PASSWORD=... mikopbx/mikopbx:latest`,
then use the container IP (not `localhost`, which bypasses API-key rights).

## Notes on the MikoPBX API (2026.9.5)

- `GET /cdr` with dates in ISO form (`2026-12-15T00:00:00`) returns no rows; `2026-12-15 00:00:00` works. The server always sends the space form.
- `GET /extensions?type=...` ignores `type`; filtering is done in the server.
- `GET /cdr:getStatsByProvider` needs both dates.
- API-key access errors come back as HTTP 401, not 403.

## License

MIT
