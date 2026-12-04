import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK, } from "jose";
import { eq } from "drizzle-orm";
import { schema, type Db } from "@flaky/db";
import { createTestDb, seedRepo } from "@flaky/db/testing";
import { authenticateUpload, generateApiToken, type AuthDeps } from "../src/server/auth";

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "https://flaky.example.com";

let db: Db;
let close: () => Promise<void>;
let privateKey: CryptoKey;
let deps: AuthDeps;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), alg: "RS256", kid: "k1" };
  deps = { db, audience: AUDIENCE, jwks: createLocalJWKSet({ keys: [jwk] }) };
});

afterAll(async () => {
  await close();
});

async function sign(opts: { repositoryId: string; issuer?: string; audience?: string; exp?: string | number }) {
  return new SignJWT({ repository_id: opts.repositoryId })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "5m")
    .sign(privateKey);
}

describe("authenticateUpload", () => {
  it("accepts a valid OIDC token for an installed repo", async () => {
    const { repoId } = await seedRepo(db, { githubRepoId: 424242 });
    const jwt = await sign({ repositoryId: "424242" });
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toEqual({
      ok: true,
      repoId,
      githubRepoId: 424242,
    });
  });

  it("rejects wrong audience", async () => {
    await seedRepo(db, { githubRepoId: 1001 });
    const jwt = await sign({ repositoryId: "1001", audience: "https://other" });
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toMatchObject({ ok: false, status: 401 });
  });

  it("rejects wrong issuer", async () => {
    await seedRepo(db, { githubRepoId: 1002 });
    const jwt = await sign({ repositoryId: "1002", issuer: "https://evil.example" });
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toMatchObject({ ok: false, status: 401 });
  });

  it("rejects expired tokens", async () => {
    await seedRepo(db, { githubRepoId: 1003 });
    const jwt = await sign({ repositoryId: "1003", exp: Math.floor(Date.now() / 1000) - 3600 });
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toMatchObject({ ok: false, status: 401 });
  });

  it("rejects tokens signed by an unknown key", async () => {
    await seedRepo(db, { githubRepoId: 1004 });
    const other = await generateKeyPair("RS256");
    const jwt = await new SignJWT({ repository_id: "1004" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("5m")
      .sign(other.privateKey);
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toMatchObject({ ok: false, status: 401 });
  });

  it("returns 403 for an unknown repository_id", async () => {
    const jwt = await sign({ repositoryId: "999999999" });
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toEqual({
      ok: false,
      status: 403,
      error: "repository not installed",
    });
  });

  it("returns 403 for a suspended installation", async () => {
    await seedRepo(db, { githubRepoId: 1005, suspended: true });
    const jwt = await sign({ repositoryId: "1005" });
    expect(await authenticateUpload(`Bearer ${jwt}`, deps)).toEqual({
      ok: false,
      status: 403,
      error: "repository not installed",
    });
  });

  it("accepts a valid ftk_ token and sets last_used_at", async () => {
    const { repoId } = await seedRepo(db, { githubRepoId: 1006 });
    const { token, hash } = generateApiToken();
    expect(token.startsWith("ftk_")).toBe(true);
    await db.insert(schema.repoTokens).values({ repoId, tokenHash: hash });
    expect(await authenticateUpload(`Bearer ${token}`, deps)).toEqual({
      ok: true,
      repoId,
      githubRepoId: 1006,
    });
    const [row] = await db.select().from(schema.repoTokens).where(eq(schema.repoTokens.tokenHash, hash));
    expect(row!.lastUsedAt).toBeInstanceOf(Date);
  });

  it("rejects a revoked ftk_ token", async () => {
    const { repoId } = await seedRepo(db, { githubRepoId: 1007 });
    const { token, hash } = generateApiToken();
    await db.insert(schema.repoTokens).values({ repoId, tokenHash: hash, revokedAt: new Date() });
    expect(await authenticateUpload(`Bearer ${token}`, deps)).toMatchObject({ ok: false, status: 401 });
  });

  it("rejects an unknown ftk_ token", async () => {
    const { token } = generateApiToken();
    expect(await authenticateUpload(`Bearer ${token}`, deps)).toMatchObject({ ok: false, status: 401 });
  });

  it("rejects ftk_ tokens whose installation is suspended", async () => {
    const { repoId } = await seedRepo(db, { githubRepoId: 1008, suspended: true });
    const { token, hash } = generateApiToken();
    await db.insert(schema.repoTokens).values({ repoId, tokenHash: hash });
    expect(await authenticateUpload(`Bearer ${token}`, deps)).toMatchObject({ ok: false, status: 403 });
  });

  it("rejects missing and non-Bearer headers", async () => {
    expect(await authenticateUpload(null, deps)).toMatchObject({ ok: false, status: 401 });
    expect(await authenticateUpload("Basic abc", deps)).toMatchObject({ ok: false, status: 401 });
  });
});
