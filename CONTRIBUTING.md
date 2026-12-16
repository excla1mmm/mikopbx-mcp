# Contributing

Thanks for helping. Bug reports, API notes from other MikoPBX versions, and pull requests are welcome.

## Setup

Node.js 22 or later for development (the server itself runs on 20.18.1+).

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run handshake    # starts dist/index.js over stdio and lists tools; no PBX needed
```

## A test PBX

```bash
docker run -d --name mikopbx -e ID_WWW_USER=1000 -e ID_WWW_GROUP=1000 \
  -e WEB_ADMIN_PASSWORD=<choose-one> mikopbx/mikopbx:latest
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' mikopbx
```

Use the container IP, not `localhost`: MikoPBX skips API-key rights for local requests, so tests through
`localhost` would hide permission bugs. Create an API key in *System → API keys*, then:

```bash
MIKOPBX_URL=https://<container-ip> MIKOPBX_API_KEY=<key> MIKOPBX_INSECURE_TLS=true node scripts/smoke.mjs
```

`smoke.mjs` calls every tool and prints a short result. Set `SMOKE_STRICT=1` to fail on any error.

## Tests and fixtures

Unit tests run the real MCP server against a fake PBX that replays responses recorded from MikoPBX
(`test/fixtures`). When you add a tool:

1. Record the real response from a test PBX into `test/fixtures/<name>.json`. Remove anything private
   (real numbers, names, IP addresses, tokens) and never commit API keys or passwords.
2. Add the route in `test/helpers.ts` and a test that checks what the model will see.
3. Add the API path to `src/permissions.ts` so `check_connection` can report it, and to the README tables.
4. Mark the tool read-only or not with annotations, and keep descriptions short and concrete.

## Changes to write tools

Write tools must support `dry_run`, go through the audit log, check their input against the PBX before
changing anything, and stay behind `MIKOPBX_ENABLE_WRITE`. Please explain in the pull request how you tested
on a real PBX.

## Pull requests

- Keep them small and focused; add a line to `CHANGELOG.md` under the unreleased version.
- CI must pass (tests on Node 22 and 24, the Node 20 start-up check, `.mcpb` and Docker builds).
- Do not change the version; maintainers do that when releasing.
