# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - unreleased

First release meant for production use.

### Added
- Read tools: `list_ivr_menus`, `list_outbound_routes`, `get_work_schedule`, `get_online_phones`,
  `get_trunk_history`, `get_sip_auth_failures`, `get_system_health`.
- `get_call_recording` (listen and download links), registered only with `MIKOPBX_ALLOW_RECORDINGS=true`.
- Prompts: `missed_calls_report`, `pbx_health_check`, `call_route`.
- `check_connection` now shows the MikoPBX version, whether it is supported, which API paths the key can
  read, which tools are affected by missing paths, and which write paths the enabled areas need.
- Write tools: `dry_run` on every tool, a change log to stderr and optionally to `MIKOPBX_AUDIT_LOG`,
  checks before changing (number already used, destination exists, queue left empty), and tool annotations
  (`readOnlyHint`, `destructiveHint`, `idempotentHint`).
- `MIKOPBX_ENABLE_WRITE` accepts areas: `employees`, `queues`, `routes` (or `true`/`all`).
- `MIKOPBX_MAX_RESPONSE_CHARS`: long lists are shortened with a note instead of flooding the model.
- A clear message when the PBX is older than MikoPBX 2026.1 (no REST API v3).
- `--help` and `--version`.
- Claude Desktop extension (`.mcpb`), `server.json` for the MCP Registry, multi-arch Docker image (amd64, arm64).
- CI (tests on Node 22 and 24, start-up check on Node 20, `.mcpb` and Docker builds) and an opt-in release workflow.
- SECURITY.md, CONTRIBUTING.md, issue templates.

### Changed
- Minimum Node.js is now 20.18.1 (was 22.19).
- The version comes from `package.json` only; `npm run metadata` keeps the other files in sync.

### Fixed

Found on a live MikoPBX 2026.9.5:

- `get_provider_statuses` now honours `type`, and `list_incoming_routes` honours `provider_id` (MikoPBX ignores both, so they are applied here).
- `get_trunk_history` says that an unknown provider id does not exist instead of asking to update MikoPBX.
- `get_system_health` works out disk usage when MikoPBX reports 0 %, reports available memory and swap, flags low memory and heavy swapping, and no longer says "No problems found" when parts could not be read.
- `get_call_history` `search` finds calls by employee or caller ID name, not only by number.
- GET requests are repeated once after HTTP 502/503/504 or a dropped connection (never changes), and timeouts explain what to do on an overloaded PBX.
- `add_queue_member` refuses numbers that do not exist or are not phones (queues, IVR), and accepts employees' mobile numbers.

## [0.1.0] - 2026-12-15

### Added
- MVP: `check_connection`, `list_employees`, `get_employee`, `list_extensions`, `get_call_history`,
  `get_missed_calls`, `get_active_calls`, `get_provider_statuses`, `list_incoming_routes`,
  `list_call_queues`, `get_call_stats_by_provider`.
- Write tools behind `MIKOPBX_ENABLE_WRITE=true`: `create_employee`, `add_queue_member`,
  `remove_queue_member`, `set_incoming_route_destination`.
- API key or login authentication, self-signed certificate options, stdio and Streamable HTTP.

[1.0.0]: https://github.com/excla1mmm/mikopbx-mcp/compare/v0.1.0...v1.0.0
[0.1.0]: https://github.com/excla1mmm/mikopbx-mcp/commits/main
