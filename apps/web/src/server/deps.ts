import { createRemoteJWKSet } from "jose";
import { createDb } from "@flaky/db";
import type { AuthDeps } from "./auth";
import { createPgBossQueue, type JobQueue } from "./queue";

const GITHUB_JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";

type UploadDeps = AuthDeps & { queue: JobQueue };

// Cached on globalThis so dev-server HMR module reloads don't leak Postgres/pg-boss connections.
const CACHE_KEY = Symbol.for("flaky.web.uploadDeps");
type GlobalWithDeps = typeof globalThis & { [CACHE_KEY]?: UploadDeps };
const store = globalThis as GlobalWithDeps;

/** Same rule as the action's api-url: trailing slashes are not part of the OIDC audience. */
export function normalizeAudience(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Lazily builds process-wide singletons; nothing reads env at import time. */
export function getUploadDeps(): UploadDeps {
  if (store[CACHE_KEY]) return store[CACHE_KEY];
  const publicUrl = process.env.PUBLIC_URL;
  if (!publicUrl) throw new Error("PUBLIC_URL is not set; it is required as the OIDC audience");
  const audience = normalizeAudience(publicUrl);
  const url = process.env.FLAKY_DATABASE_URL ?? "postgres://flaky:flaky@localhost:5432/flaky";
  const deps: UploadDeps = {
    db: createDb(url).db,
    queue: createPgBossQueue(url),
    audience,
    jwks: createRemoteJWKSet(new URL(GITHUB_JWKS_URL)),
  };
  store[CACHE_KEY] = deps;
  return deps;
}
