import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MikoPbxClient } from "../client.js";
import { InputError, ok, run } from "../util.js";
import { READ_ONLY, type Row } from "./common.js";
import type { CdrGroup } from "./read.js";

/**
 * Call recordings are personal data. This tool is registered only when
 * MIKOPBX_ALLOW_RECORDINGS=true. MikoPBX gives each recording a temporary
 * link that works without signing in for about an hour after its last use.
 */
export function registerRecordingTools(server: McpServer, client: MikoPbxClient, baseUrl: string): void {
  server.registerTool(
    "get_call_recording",
    {
      title: "Call recording links",
      description:
        "Links to the recordings of one call (linkedid from get_call_history or get_missed_calls), one per recorded leg, " +
        "with who talked and for how long. The links work without signing in to MikoPBX for about an hour, so share them only with " +
        "people allowed to hear the call.",
      inputSchema: {
        linkedid: z.string().min(3).max(100).describe("Call id (linkedid) from get_call_history"),
      },
      annotations: READ_ONLY,
    },
    ({ linkedid }) =>
      run(async () => {
        const data = await client.get<{ records: CdrGroup[] }>("/cdr", { linkedid, limit: 10 });
        const call = data.records.find((c) => c.linkedid === linkedid) ?? data.records[0];
        if (!call) throw new InputError(`No call with linkedid "${linkedid}". Take it from get_call_history.`);
        const legs = (call.records ?? []) as Row[];
        const recordings = legs
          .filter((l) => typeof l.playback_url === "string" && l.playback_url)
          .map((l) => ({
            leg_id: l.id,
            start: l.start,
            from: l.src_num,
            to: l.dst_num,
            talk_sec: l.billsec,
            listen_url: baseUrl + String(l.playback_url),
            download_url: l.download_url ? baseUrl + String(l.download_url) : undefined,
          }));
        const missingFiles = legs.filter((l) => l.recordingfile && !l.playback_url).length;
        return ok({
          linkedid: call.linkedid,
          start: call.start,
          from: call.src_num,
          to: call.dst_num,
          status: call.disposition,
          recordings,
          note: recordings.length
            ? "Links stop working about an hour after their last use; ask again for fresh ones."
            : missingFiles
              ? "The call was recorded, but the files are no longer on the PBX (deleted or moved by storage rules)."
              : "This call has no recording. Check that call recording is turned on in MikoPBX.",
        });
      }),
  );
}
