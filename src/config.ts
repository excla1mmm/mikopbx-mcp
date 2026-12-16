import { readFileSync } from "node:fs";

/**
 * Runtime configuration, read from environment variables.
 *
 * Authentication: either MIKOPBX_API_KEY (recommended: a key created in
 * MikoPBX under Settings -> API Keys with read-only paths), or
 * MIKOPBX_LOGIN + MIKOPBX_PASSWORD (web admin account, JWT login).
 */
export interface Config {
  /** Base URL of the PBX web interface, e.g. https://pbx.example.com */
  baseUrl: string;
  apiKey?: string;
  login?: string;
  password?: string;
  /** Write tools are registered only when this is true. */
  enableWrite: boolean;
  /** Skip TLS certificate verification (self-signed PBX certificate). */
  insecureTls: boolean;
  /** PEM bundle to trust in addition to the system CAs. */
  caCert?: string;
  timeoutMs: number;
}

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

function flag(value: string | undefined): boolean {
  return value !== undefined && TRUE_VALUES.has(value.trim().toLowerCase());
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawUrl = env.MIKOPBX_URL?.trim();
  if (!rawUrl) {
    throw new ConfigError(
      "MIKOPBX_URL is not set. Example: MIKOPBX_URL=https://pbx.example.com",
    );
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ConfigError(`MIKOPBX_URL is not a valid URL: ${rawUrl}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError("MIKOPBX_URL must start with https:// or http://");
  }

  const apiKey = env.MIKOPBX_API_KEY?.trim() || undefined;
  const login = env.MIKOPBX_LOGIN?.trim() || undefined;
  const password = env.MIKOPBX_PASSWORD || undefined;
  if (!apiKey && !(login && password)) {
    throw new ConfigError(
      "Set MIKOPBX_API_KEY (recommended) or both MIKOPBX_LOGIN and MIKOPBX_PASSWORD.",
    );
  }

  let caCert: string | undefined;
  if (env.MIKOPBX_CA_CERT?.trim()) {
    try {
      caCert = readFileSync(env.MIKOPBX_CA_CERT.trim(), "utf8");
    } catch (err) {
      throw new ConfigError(
        `Cannot read MIKOPBX_CA_CERT file: ${(err as Error).message}`,
      );
    }
  }

  const timeoutMs = Number(env.MIKOPBX_TIMEOUT_MS ?? 30000);

  return {
    baseUrl: url.origin + url.pathname.replace(/\/+$/, ""),
    apiKey,
    login,
    password,
    enableWrite: flag(env.MIKOPBX_ENABLE_WRITE),
    insecureTls: flag(env.MIKOPBX_INSECURE_TLS),
    caCert,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000,
  };
}
