import { appendFile } from "node:fs/promises";
import { sanitize } from "./sanitize.js";

export interface ChangeRecord {
  tool: string;
  target: string;
  before?: unknown;
  after?: unknown;
  result: "changed" | "unchanged" | "error";
  error?: string;
}

/**
 * Change log of write tools: one JSON line per change on stderr, and in the
 * MIKOPBX_AUDIT_LOG file when it is set. Secrets never reach these records.
 */
export class AuditLog {
  constructor(
    private readonly file?: string,
    private readonly stderr: (line: string) => void = (line) => process.stderr.write(line + "\n"),
  ) {}

  async record(change: ChangeRecord): Promise<void> {
    const line = JSON.stringify(sanitize({ time: new Date().toISOString(), ...change }));
    this.stderr(`[mikopbx-mcp] change ${line}`);
    if (!this.file) return;
    try {
      await appendFile(this.file, line + "\n", { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      this.stderr(`[mikopbx-mcp] cannot write MIKOPBX_AUDIT_LOG ${this.file}: ${(err as Error).message}`);
    }
  }
}
