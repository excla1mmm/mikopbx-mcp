import { readFileSync } from "node:fs";

/** Version from package.json: the one place it is written. */
export const SERVER_VERSION: string = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

export const SERVER_NAME = "mikopbx-mcp";

/**
 * Oldest MikoPBX release with REST API v3 this server is tested against.
 * Older releases have no /pbxcore/api/v3 and answer 404.
 */
export const MIN_MIKOPBX_VERSION = "2026.1";
