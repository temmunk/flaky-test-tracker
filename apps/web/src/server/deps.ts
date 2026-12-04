import { createRemoteJWKSet } from "jose";
import { createDb } from "@flaky/db";
import type { AuthDeps } from "./auth";
import { createPgBossQueue, type JobQueue } from "./queue";

const GITHUB_JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";

type UploadDeps = AuthDeps & { queue: JobQueue };

let cached: UploadDeps | undefined;

/** Lazily builds process-wide singletons; nothing reads env at import time. */
export function getUploadDeps(): UploadDeps {
  if (cached) return cached;
  const audience = process.env.PUBLIC_URL;
  if (!audience) throw new Error("PUBLIC_URL is not set; it is required as the OIDC audience");
  const url = process.env.FLAKY_DATABASE_URL ?? "postgres://flaky:flaky@localhost:5432/flaky";
  cached = {
    db: createDb(url).db,
    queue: createPgBossQueue(url),
    audience,
    jwks: createRemoteJWKSet(new URL(GITHUB_JWKS_URL)),
  };
  return cached;
}
