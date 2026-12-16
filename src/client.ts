import { Agent, fetch as undiciFetch } from "undici";
import { MIN_MIKOPBX_VERSION } from "./version.js";

const OLD_PBX_HINT =
  `This server needs MikoPBX ${MIN_MIKOPBX_VERSION} or later (REST API v3); update the PBX if it is older.`;
import type { Config } from "./config.js";

export const API_PREFIX = "/pbxcore/api/v3";

export type Query = Record<string, string | number | boolean | undefined | null>;

/** Minimal fetch signature, so tests can pass a stub. */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    dispatcher?: unknown;
  },
) => Promise<{ status: number; text(): Promise<string> }>;

/** Envelope every MikoPBX REST v3 response is wrapped in. */
export interface ApiEnvelope<T = unknown> {
  result: boolean;
  data: T;
  messages?: unknown;
  httpCode?: number;
}

const RETRY_STATUS = new Set([502, 503, 504]);

const SLOW_PBX_HINT =
  "The PBX may be overloaded (low memory, busy API workers): narrow the period or filters, try again later, " +
  "or raise MIKOPBX_TIMEOUT_MS.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class MikoPbxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
  ) {
    super(message);
  }
}

function flattenMessages(messages: unknown): string {
  if (!messages) return "";
  if (typeof messages === "string") return messages;
  if (Array.isArray(messages)) return messages.map(flattenMessages).filter(Boolean).join("; ");
  if (typeof messages === "object") {
    return Object.values(messages as Record<string, unknown>)
      .map(flattenMessages)
      .filter(Boolean)
      .join("; ");
  }
  return String(messages);
}

export class MikoPbxClient {
  private token?: string;
  private tokenExpiresAt = 0;
  private readonly dispatcher?: Agent;
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly config: Config,
    fetchImpl?: FetchLike,
  ) {
    if (config.insecureTls || config.caCert) {
      this.dispatcher = new Agent({
        connect: config.insecureTls
          ? { rejectUnauthorized: false }
          : { ca: config.caCert },
      });
    }
    this.fetchImpl = fetchImpl ?? (undiciFetch as unknown as FetchLike);
  }

  get authMode(): "api-key" | "login" {
    return this.config.apiKey ? "api-key" : "login";
  }

  /** GET request; returns the `data` field of the envelope. */
  get<T = unknown>(path: string, query?: Query): Promise<T> {
    return this.request<T>("GET", path, query);
  }

  post<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("POST", path, undefined, body);
  }

  patch<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PATCH", path, undefined, body);
  }

  async request<T>(
    method: string,
    path: string,
    query?: Query,
    body?: unknown,
    retried = false,
  ): Promise<T> {
    const url = this.buildUrl(path, query);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    headers.Authorization = `Bearer ${await this.bearer()}`;

    const res = await this.sendWithRetry(url, method, headers, body);
    const envelope = this.parse(res.text, res.status, path);

    if (res.status === 401 && this.authMode === "login" && !retried) {
      // Access token expired or was revoked: log in again once.
      this.token = undefined;
      return this.request<T>(method, path, query, body, true);
    }

    if (res.status >= 400 || envelope.result === false) {
      throw new MikoPbxError(this.describeError(res.status, envelope, path), res.status, path);
    }
    return envelope.data as T;
  }

  private buildUrl(path: string, query?: Query): string {
    const url = new URL(this.config.baseUrl + API_PREFIX + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || value === "") continue;
      url.searchParams.set(key, String(value));
    }
    // MikoPBX custom methods use "resource:method"; keep the colon readable.
    return url.toString().replace(/%3A/gi, ":");
  }

  /**
   * Send once; a GET that fails with 502/503/504 or a dropped connection is
   * sent once more after a short pause, but only if the first try left at
   * least half of the timeout, so a slow PBX does not double the wait.
   * Changes (POST, PATCH) are never repeated.
   */
  private async sendWithRetry(
    url: string,
    method: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<{ status: number; text: string }> {
    const started = Date.now();
    const retryable = method === "GET";
    let res: { status: number; text: string };
    try {
      res = await this.send(url, method, headers, body);
    } catch (err) {
      const timedOut = err instanceof MikoPbxError && /did not answer/.test(err.message);
      if (!retryable || timedOut || !(err instanceof MikoPbxError) || err.status !== 0 || !this.retryBudgetLeft(started)) {
        throw err;
      }
      await sleep(this.retryDelay());
      return this.send(url, method, headers, body);
    }
    if (retryable && RETRY_STATUS.has(res.status) && this.retryBudgetLeft(started)) {
      await sleep(this.retryDelay());
      return this.send(url, method, headers, body);
    }
    return res;
  }

  private retryBudgetLeft(started: number): boolean {
    return Date.now() - started < this.config.timeoutMs / 2;
  }

  private retryDelay(): number {
    return Math.min(1000, Math.round(this.config.timeoutMs / 20));
  }

  private async send(
    url: string,
    method: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<{ status: number; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        dispatcher: this.dispatcher,
      });
      return { status: res.status, text: await res.text() };
    } catch (err) {
      const e = err as Error & { cause?: { code?: string; message?: string } };
      const code = e.cause?.code ?? "";
      if (e.name === "AbortError") {
        throw new MikoPbxError(`MikoPBX did not answer within ${this.config.timeoutMs} ms. ${SLOW_PBX_HINT}`, 0, url);
      }
      if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) {
        throw new MikoPbxError(
          `TLS certificate of ${this.config.baseUrl} is not trusted (${code}). ` +
            "Set MIKOPBX_CA_CERT to the PBX certificate, or MIKOPBX_INSECURE_TLS=true for a self-signed certificate on a trusted network.",
          0,
          url,
        );
      }
      throw new MikoPbxError(
        `Cannot reach MikoPBX at ${this.config.baseUrl}: ${e.cause?.message ?? e.message}`,
        0,
        url,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private parse(text: string, status: number, path: string): ApiEnvelope {
    try {
      return JSON.parse(text) as ApiEnvelope;
    } catch {
      throw new MikoPbxError(
        `MikoPBX returned a non-JSON response (HTTP ${status}) for ${path}. Check MIKOPBX_URL.` +
          (status === 404 ? " " + OLD_PBX_HINT : ""),
        status,
        path,
      );
    }
  }

  private describeError(status: number, envelope: ApiEnvelope, path: string): string {
    const detail = flattenMessages(envelope.messages);
    if (status === 401 || status === 403) {
      if (this.authMode === "api-key") {
        const resource = path.split(/[/:?]/).filter(Boolean)[0] ?? "";
        return (
          `Access denied for ${path} (HTTP ${status}). The API key is invalid, or it has no rights ` +
          `for this path. In the MikoPBX web interface open System -> API keys and allow "/api/v3/${resource}".`
        );
      }
      return `Access denied for ${path} (HTTP ${status}). ${detail}`.trim();
    }
    if (status === 404 && /endpoint not found/i.test(detail)) {
      return `MikoPBX has no API endpoint ${path} (HTTP 404). ${OLD_PBX_HINT}`;
    }
    const message = `MikoPBX error for ${path} (HTTP ${status})${detail ? ": " + detail : ""}`;
    return RETRY_STATUS.has(status) ? `${message.replace(/\.$/, "")}. ${SLOW_PBX_HINT}` : message;
  }

  private async bearer(): Promise<string> {
    if (this.config.apiKey) return this.config.apiKey;
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;

    const res = await this.send(
      this.buildUrl("/auth:login"),
      "POST",
      { Accept: "application/json", "Content-Type": "application/json" },
      { login: this.config.login, password: this.config.password },
    );
    const envelope = this.parse(res.text, res.status, "/auth:login") as ApiEnvelope<{
      accessToken?: string;
      expiresIn?: number;
    }>;
    const token = envelope.data?.accessToken;
    if (res.status >= 400 || !envelope.result || !token) {
      throw new MikoPbxError(
        `Login to MikoPBX failed (HTTP ${res.status}). Check MIKOPBX_LOGIN and MIKOPBX_PASSWORD. ${flattenMessages(envelope.messages)}`.trim(),
        res.status,
        "/auth:login",
      );
    }
    const ttl = (envelope.data.expiresIn ?? 900) * 1000;
    this.token = token;
    // Renew a minute before the token expires.
    this.tokenExpiresAt = Date.now() + Math.max(ttl - 60_000, 30_000);
    return token;
  }
}
