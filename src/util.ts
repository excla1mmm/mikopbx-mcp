import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MikoPbxError } from "./client.js";
import { sanitize } from "./sanitize.js";

let responseLimit = 60_000;

/** Largest tool response in characters (MIKOPBX_MAX_RESPONSE_CHARS). */
export function setResponseLimit(chars: number): void {
  responseLimit = chars;
}

type Json = Record<string, unknown>;

/** Arrays at the top level or one level down, with their location, longest first. */
function arraysIn(value: Json): Array<{ owner: Json; key: string; path: string }> {
  const found: Array<{ owner: Json; key: string; path: string; size: number }> = [];
  for (const [key, v] of Object.entries(value)) {
    if (Array.isArray(v)) found.push({ owner: value, key, path: key, size: JSON.stringify(v).length });
    else if (v && typeof v === "object") {
      for (const [k2, v2] of Object.entries(v as Json)) {
        if (Array.isArray(v2)) {
          found.push({ owner: v as Json, key: k2, path: `${key}.${k2}`, size: JSON.stringify(v2).length });
        }
      }
    }
  }
  return found.sort((a, b) => b.size - a.size);
}

/**
 * Keep a response under `limit` characters by shortening its longest lists.
 * A `_truncated` note tells the model what was cut and how to get the rest.
 */
export function fitResponse(value: unknown, limit = responseLimit): string {
  let text = JSON.stringify(value);
  if (text.length <= limit) return text;

  if (value && typeof value === "object") {
    const root: Json = Array.isArray(value) ? { items: [...value] } : { ...(value as Json) };
    const cut: Record<string, { shown: number; total: number }> = {};
    for (let round = 0; round < 40 && text.length > limit; round++) {
      const target = arraysIn(root).find((a) => (a.owner[a.key] as unknown[]).length > 1);
      if (!target) break;
      const list = target.owner[target.key] as unknown[];
      if (target.owner !== root) {
        // Copy the parent before changing it, so the caller's object stays intact.
        const parentKey = target.path.split(".")[0]!;
        root[parentKey] = { ...(root[parentKey] as Json) };
        target.owner = root[parentKey] as Json;
      }
      cut[target.path] ??= { shown: list.length, total: list.length };
      const keep = Math.max(1, Math.floor(list.length / 2));
      target.owner[target.key] = list.slice(0, keep);
      cut[target.path]!.shown = keep;
      root._truncated = {
        lists: cut,
        hint: "The response was too long and lists were cut. Narrow the period or filter, or use limit/offset.",
      };
      text = JSON.stringify(root);
    }
  }
  if (text.length <= limit) return text;
  return (
    text.slice(0, limit) +
    `... [response cut at ${limit} characters; narrow the request or raise MIKOPBX_MAX_RESPONSE_CHARS]`
  );
}

/** Wrap a JSON-serialisable value as a tool result: secrets removed, size limited. */
export function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: fitResponse(sanitize(value)) }] };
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
