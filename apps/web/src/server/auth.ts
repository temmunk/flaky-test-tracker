import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { schema, type Db } from "@flaky/db";

export type AuthResult =
  | {
      ok: true;
      repoId: number;
      githubRepoId: number;
      /** Present for OIDC tokens carrying run_id/run_attempt: the workflow run the token was issued to. */
      oidc?: { runId: number; runAttempt: number };
    }
  | { ok: false; status: 401 | 403; error: string };

export type AuthDeps = { db: Db; audience: string; jwks: JWTVerifyGetKey };

export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const TOKEN_PREFIX = "ftk_";

const unauthorized = (error: string): AuthResult => ({ ok: false, status: 401, error });
const notInstalled: AuthResult = { ok: false, status: 403, error: "repository not installed" };

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateApiToken(): { token: string; hash: string } {
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { token, hash: hashApiToken(token) };
}

export async function authenticateUpload(authorization: string | null, deps: AuthDeps): Promise<AuthResult> {
  const match = authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!match) return unauthorized("missing bearer token");
  const bearer = match[1]!;
  return bearer.startsWith(TOKEN_PREFIX) ? authenticateApiToken(bearer, deps.db) : authenticateOidc(bearer, deps);
}

async function authenticateApiToken(token: string, db: Db): Promise<AuthResult> {
  const [row] = await db
    .select({
      tokenId: schema.repoTokens.id,
      repoId: schema.repos.id,
      githubRepoId: schema.repos.githubRepoId,
      suspendedAt: schema.installations.suspendedAt,
    })
    .from(schema.repoTokens)
    .innerJoin(schema.repos, eq(schema.repos.id, schema.repoTokens.repoId))
    .innerJoin(schema.installations, eq(schema.installations.id, schema.repos.installationId))
    .where(and(eq(schema.repoTokens.tokenHash, hashApiToken(token)), isNull(schema.repoTokens.revokedAt)));
  if (!row) return unauthorized("invalid token");
  if (row.suspendedAt) return notInstalled;
  await db.update(schema.repoTokens).set({ lastUsedAt: new Date() }).where(eq(schema.repoTokens.id, row.tokenId));
  return { ok: true, repoId: row.repoId, githubRepoId: row.githubRepoId };
}

function isTokenRejection(err: unknown): boolean {
  return (
    err instanceof errors.JWTExpired ||
    err instanceof errors.JWTClaimValidationFailed ||
    err instanceof errors.JWTInvalid ||
    err instanceof errors.JWSInvalid ||
    err instanceof errors.JWSSignatureVerificationFailed ||
    err instanceof errors.JWKSNoMatchingKey ||
    err instanceof errors.JWKSMultipleMatchingKeys ||
    err instanceof errors.JOSEAlgNotAllowed ||
    err instanceof errors.JOSENotSupported ||
    err instanceof errors.JWKInvalid
  );
}

async function authenticateOidc(token: string, deps: AuthDeps): Promise<AuthResult> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, deps.jwks, {
      issuer: GITHUB_OIDC_ISSUER,
      audience: deps.audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "repository_id"],
    }));
  } catch (err) {
    // Only genuine token-verification failures are 401. JWKS fetch/timeout/malformed-set
    // failures are infrastructure errors: rethrow so callers return 5xx and clients retry.
    if (isTokenRejection(err)) return unauthorized("invalid token");
    throw err;
  }
  // GitHub sends repository_id, run_id and run_attempt as strings.
  const githubRepoId = intClaim(payload.repository_id);
  if (!Number.isSafeInteger(githubRepoId)) return unauthorized("invalid repository_id claim");

  let oidc: { runId: number; runAttempt: number } | undefined;
  if (payload.run_id !== undefined || payload.run_attempt !== undefined) {
    const runId = intClaim(payload.run_id);
    const runAttempt = intClaim(payload.run_attempt);
    // Fail closed: a token that names a run must name it completely and validly.
    if (!Number.isSafeInteger(runId) || !Number.isSafeInteger(runAttempt)) return unauthorized("invalid run claims");
    oidc = { runId, runAttempt };
  }

  const [row] = await deps.db
    .select({ repoId: schema.repos.id, suspendedAt: schema.installations.suspendedAt })
    .from(schema.repos)
    .innerJoin(schema.installations, eq(schema.installations.id, schema.repos.installationId))
    .where(eq(schema.repos.githubRepoId, githubRepoId));
  if (!row || row.suspendedAt) return notInstalled;
  return { ok: true, repoId: row.repoId, githubRepoId, ...(oidc ? { oidc } : {}) };
}

function intClaim(claim: unknown): number {
  return typeof claim === "number" ? claim : typeof claim === "string" && /^\d+$/.test(claim) ? Number(claim) : NaN;
}
