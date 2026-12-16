import { z } from "zod";
import type { MikoPbxClient } from "../client.js";
import { htmlToText } from "../sanitize.js";

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export type Row = Record<string, unknown>;

export const limit = (max: number, def: number) =>
  z.number().int().min(1).max(max).optional().describe(`Maximum rows to return (1-${max}, default ${def})`);

/** Read records one by one, at most `parallel` requests at a time. */
export async function mapLimited<T, R>(items: T[], parallel: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(parallel, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Plain text of a MikoPBX "*_represent" field, or undefined when empty. */
export function text(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return htmlToText(value);
}

/** Get a resource list and the full record of each item (lists omit some fields). */
export async function listWithDetails(
  client: MikoPbxClient,
  path: string,
): Promise<Array<{ item: Row; full: Row }>> {
  const list = await client.get<Row[]>(path);
  return mapLimited(list, 5, async (item) => ({
    item,
    full: await client.get<Row>(`${path}/${encodeURIComponent(String(item.id))}`),
  }));
}
