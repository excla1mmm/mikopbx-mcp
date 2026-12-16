# Security

mikopbx-mcp gives an AI assistant access to a phone system. This page explains what that access
covers and how to keep it small.

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private
[security advisory](../../security/advisories/new) form for this repository, or contact the maintainers
privately. Include the version, how the server was run, and the steps to reproduce.
We aim to answer within a week.

Supported versions: the latest 1.x release.

## What the server can reach

- Everything the MikoPBX API key (or login) can reach. MikoPBX checks the key's rights on every request;
  this server cannot do more than the key allows.
- With login and password instead of a key, the server has full admin rights. Use that only for testing.

## Recommendations

1. **Use a dedicated API key with `read` only on the paths you need.** The list is in the README.
   `check_connection` shows what the key can read.
2. **`read` on `/api/v3/sip` includes reading SIP passwords** (`sip/{id}:getSecret`) through the API.
   This server never calls it and hides secret fields in every response, but anyone holding the key could.
   Leave the path out if you don't need phone status and SIP attack reports.
3. **Never give `write` on `/api/v3/system`.** In MikoPBX it includes running shell commands on the PBX.
   This server never needs it.
4. **Do not run the server on the PBX itself.** MikoPBX treats requests from `127.0.0.1` as trusted and skips
   authentication and key rights for them.
5. **Keep write tools off** unless you need them, and enable only the areas you need
   (`MIKOPBX_ENABLE_WRITE=queues`). Try changes with `dry_run` first. Set `MIKOPBX_AUDIT_LOG` to keep a record.
6. **Verify the PBX certificate.** Prefer `MIKOPBX_CA_CERT` over `MIKOPBX_INSECURE_TLS=true`.

## Things to know

- **Caller data is untrusted.** Caller names, numbers and IVR texts are typed by outsiders and returned to the
  model. A caller could set a name that reads like an instruction. The server tells the model to treat such
  fields as data, and MCP clients ask before each tool call, but keep write tools off on systems where that
  matters, and read what a tool call will do before approving it.
- **Call recordings are personal data.** `get_call_recording` is off unless `MIKOPBX_ALLOW_RECORDINGS=true`.
  MikoPBX's recording links contain a token and work **without authentication** for about an hour after the last
  use, so anyone who gets a link can play the file in that time. Recording calls may need consent under your
  local law.
- **Secrets in responses** (SIP passwords, keys, tokens) are replaced with `[hidden]`. `create_employee`
  generates a SIP password and never returns it.
- **HTTP mode**: the token in the URL (`/mcp/<token>`) or in `Authorization: Bearer` is the only protection.
  Always put the server behind HTTPS, use a long random token, a read-only API key, and treat the connector URL
  like a password. Do not expose the HTTP port to the internet without HTTPS.
- **Logs** go to stderr. Changes are logged with before and after values; secrets are hidden there too.
  The audit file is created with mode 600.
