import { gunzipSync } from "node:zlib";
import { UploadPayload } from "@flaky/core";
import { authenticateUpload, type AuthDeps } from "./auth";
import { ingestUpload, UploadConflictError } from "./ingest";
import type { JobQueue } from "./queue";

export const MAX_COMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_DECOMPRESSED_BYTES = 250 * 1024 * 1024;

const json = (status: number, body: unknown) => Response.json(body, { status });
const tooLarge = () => json(413, { error: "payload too large" });
const UPLOAD_CONFLICT =
  "upload key conflict: another upload already used this run/attempt/job/matrix — set the `matrix` input for matrix jobs";

/** Reads the body, aborting as soon as more than `limit` bytes have arrived. Returns null when over the limit. */
async function readBodyCapped(req: Request, limit: number): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function handleUploadRequest(req: Request, deps: AuthDeps & { queue: JobQueue }): Promise<Response> {
  try {
    if (req.headers.get("content-encoding")?.trim().toLowerCase() !== "gzip") {
      return json(415, { error: "Content-Encoding: gzip required" });
    }
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_COMPRESSED_BYTES) return tooLarge();

    const auth = await authenticateUpload(req.headers.get("authorization"), deps);
    if (!auth.ok) return json(auth.status, { error: auth.error });

    const compressed = await readBodyCapped(req, MAX_COMPRESSED_BYTES);
    if (!compressed) return tooLarge();

    let raw: Buffer;
    try {
      raw = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (err instanceof RangeError || code === "ERR_BUFFER_TOO_LARGE") return tooLarge();
      return json(400, { error: "invalid gzip body" });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      return json(400, { error: "invalid JSON body" });
    }
    const result = UploadPayload.safeParse(parsed);
    if (!result.success) return json(400, { error: "invalid payload", issues: result.error.issues });

    if (result.data.context.repositoryId !== auth.githubRepoId) {
      return json(403, { error: "repository mismatch" });
    }
    // An OIDC token is bound to one workflow run attempt; it may only upload results for that run.
    const { oidc } = auth;
    if (oidc && (result.data.context.runId !== oidc.runId || result.data.context.runAttempt !== oidc.runAttempt)) {
      return json(403, { error: "run mismatch" });
    }

    const verdict = await ingestUpload(deps.db, deps.queue, auth.repoId, result.data);
    return json(200, verdict);
  } catch (err) {
    if (err instanceof UploadConflictError) return json(409, { error: UPLOAD_CONFLICT });
    console.error("upload handler failed", err);
    return json(500, { error: "internal error" });
  }
}
