import { getUploadDeps } from "@/server/deps";
import { handleUploadRequest } from "@/server/upload-handler";

// Note: `runtime`/`dynamic` segment configs are rejected by next.config's cacheComponents;
// POST handlers are always dynamic and default to the Node.js runtime.
export async function POST(req: Request): Promise<Response> {
  let deps;
  try {
    deps = getUploadDeps();
  } catch (err) {
    console.error("upload deps unavailable", err);
    return Response.json({ error: "internal error" }, { status: 500 });
  }
  return handleUploadRequest(req, deps);
}
