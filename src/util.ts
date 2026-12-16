import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MikoPbxError } from "./client.js";
import { sanitize } from "./sanitize.js";

/** Wrap a JSON-serialisable value as a tool result, secrets removed. */
export function ok(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(sanitize(value), null, 2) }],
  };
}

export function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Run a tool body and turn MikoPBX/validation errors into readable tool errors. */
export async function run(body: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await body();
  } catch (err) {
    if (err instanceof MikoPbxError || err instanceof InputError) return fail(err.message);
    return fail(`Unexpected error: ${(err as Error).message}`);
  }
}

export class InputError extends Error {}

const DATE_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Normalise a date for MikoPBX CDR filters.
 *
 * CDR times are PBX wall-clock time without a timezone. MikoPBX accepts
 * "YYYY-MM-DD" (whole day) and "YYYY-MM-DD HH:MM:SS"; in 2026.9.5 the ISO
 * form with "T" passes validation but returns no rows, so the space form is
 * always sent.
 */
export function pbxDate(value: string | undefined, field: string): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const m = DATE_RE.exec(value.trim());
  if (!m) {
    throw new InputError(
      `${field}: use "YYYY-MM-DD" or "YYYY-MM-DD HH:MM[:SS]" in the PBX's local time, without a timezone. Got "${value}".`,
    );
  }
  const [, day, hh, mm, ss] = m;
  if (hh === undefined) return day;
  return `${day} ${hh}:${mm}:${ss ?? "00"}`;
}

/** Last N digits of a phone number, for matching "+7 916..." with "8916...". */
export function phoneKey(num: string | undefined, digits = 10): string {
  const d = (num ?? "").replace(/\D/g, "");
  return d.length > digits ? d.slice(-digits) : d;
}
