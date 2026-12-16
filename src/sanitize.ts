/**
 * Output hygiene for data that goes to the language model.
 *
 * 1. Secrets never leave the server: SIP passwords, provider secrets, API
 *    keys and similar fields are replaced with "[hidden]". MikoPBX returns
 *    some of them (for example `sip_secret` of an employee) to an admin token.
 * 2. `*_represent` fields carry HTML for the web UI; they are turned into
 *    plain text so the model sees "IVR menu: Main voice menu <2003>".
 * 3. UI-only noise (avatars, icons) is dropped to save context.
 */

const SECRET_KEY = /(secret|password|passwd|^key$|_key$|api_?key|token|private)/i;
const NOT_SECRET = new Set(["has_key", "key_display", "tokenType"]);
const DROP_KEYS = new Set(["avatar", "user_avatar", "stateColor"]);

export const HIDDEN = "[hidden]";

/** A real HTML tag such as <b>, <i class=...> or </span>; "<2003>" is not one. */
const HTML_TAG = /<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i;

export function htmlToText(value: string): string {
  if (!/[<&]/.test(value)) return value;
  return value
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&nbsp;?/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitize<T>(value: T): T {
  return walk(value, "") as T;
}

function walk(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value.map((item) => walk(item, key));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DROP_KEYS.has(k)) continue;
      if (!NOT_SECRET.has(k) && SECRET_KEY.test(k) && v !== null && typeof v !== "object" && typeof v !== "boolean") {
        out[k] = v === "" ? "" : HIDDEN;
        continue;
      }
      out[k] = walk(v, k);
    }
    return out;
  }
  if (typeof value === "string" && (key.endsWith("represent") || HTML_TAG.test(value))) {
    return htmlToText(value);
  }
  return value;
}
