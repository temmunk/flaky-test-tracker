import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { count, eq } from "drizzle-orm";
import { VerdictResponse, type UploadPayload } from "@flaky/core";
import { schema, type Db } from "@flaky/db";
import { createTestDb, seedRepo } from "@flaky/db/testing";
import { generateApiToken } from "../src/server/auth";
import { handleUploadRequest } from "../src/server/upload-handler";
import type { JobName, JobQueue } from "../src/server/queue";

let db: Db;
let close: () => Promise<void>;
let deps: Parameters<typeof handleUploadRequest>[1];
let runCounter = 5000;
let signingKey: CryptoKey;

class FakeQueue implements JobQueue {
  calls: { name: JobName; data: Record<string, unknown> }[] = [];
  async send(name: JobName, data: Record<string, unknown>) {
    this.calls.push({ name, data });
  }
}

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "RS256", kid: "k1" };
  deps = { db, audience: "https://flaky.example.com", jwks: createLocalJWKSet({ keys: [jwk] }), queue: new FakeQueue() };
});
afterAll(async () => {
  await close();
});

async function seedWithToken(githubRepoId: number) {
  const { repoId } = await seedRepo(db, { githubRepoId });
  const { token, hash } = generateApiToken();
  await db.insert(schema.repoTokens).values({ repoId, tokenHash: hash });
  return { repoId, token };
}

function payload(repositoryId: number, sha = "a".repeat(40)): UploadPayload {
  return {
    version: 1,
    context: {
      repository: "o/r",
      repositoryId,
      sha,
      branch: "main",
      prNumber: null,
      workflow: "ci",
      job: "test",
      matrix: "",
      runId: ++runCounter,
      runAttempt: 1,
    },
    results: [{ framework: "junit", suite: "S", name: "t1", status: "pass", durationMs: 5 }],
  };
}

function request(body: BodyInit | null, headers: Record<string, string>) {
  return new Request("http://localhost/api/v1/uploads", { method: "POST", body, headers });
}
const gz = (v: unknown) => gzipSync(Buffer.from(JSON.stringify(v)));

async function oidcToken(claims: Record<string, string>) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer("https://token.actions.githubusercontent.com")
    .setAudience(deps.audience)
    .setExpirationTime("5m")
    .sign(signingKey);
}

describe("handleUploadRequest", () => {
  it("returns 409 for a conflicting re-upload under the same key and keeps the first upload", async () => {
    const { repoId, token } = await seedWithToken(7020);
    const first = payload(7020);
    const headers = { "content-encoding": "gzip", authorization: `Bearer ${token}` };
    expect((await handleUploadRequest(request(gz(first), headers), deps)).status).toBe(200);
    const second = { ...first, results: [{ framework: "junit", suite: "S", name: "t1", status: "fail", durationMs: 5 }] };
    const res = await handleUploadRequest(request(gz(second), headers), deps);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error:
        "upload key conflict: another upload already used this run/attempt/job/matrix — set the `matrix` input for matrix jobs",
    });
    const rows = await db.select().from(schema.testResults).where(eq(schema.testResults.repoId, repoId));
    expect(rows.map((r) => r.status)).toEqual(["pass"]);
  });

  it("accepts an OIDC upload whose run id and attempt match the token", async () => {
    await seedRepo(db, { githubRepoId: 7021 });
    const p = payload(7021);
    const jwt = await oidcToken({ repository_id: "7021", run_id: String(p.context.runId), run_attempt: "1" });
    const res = await handleUploadRequest(
      request(gz(p), { "content-encoding": "gzip", authorization: `Bearer ${jwt}` }),
      deps,
    );
    expect(res.status).toBe(200);
  });

  it("rejects an OIDC upload for another run or attempt with 403 and ingests nothing", async () => {
    const { repoId } = await seedRepo(db, { githubRepoId: 7022 });
    for (const claims of [
      { run_id: "1", run_attempt: "1" },
      { run_id: "RUN", run_attempt: "2" },
    ]) {
      const p = payload(7022);
      const runId = claims.run_id === "RUN" ? String(p.context.runId) : claims.run_id;
      const jwt = await oidcToken({ repository_id: "7022", run_id: runId, run_attempt: claims.run_attempt });
      const res = await handleUploadRequest(
        request(gz(p), { "content-encoding": "gzip", authorization: `Bearer ${jwt}` }),
        deps,
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "run mismatch" });
    }
    const [{ n }] = await db.select({ n: count() }).from(schema.runs).where(eq(schema.runs.repoId, repoId));
    expect(n).toBe(0);
  });

  it("accepts a valid gzip upload and returns a verdict", async () => {
    const { token } = await seedWithToken(7001);
    const res = await handleUploadRequest(
      request(gz(payload(7001)), { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(200);
    expect(VerdictResponse.safeParse(await res.json()).success).toBe(true);
  });

  it("requires Content-Encoding gzip", async () => {
    const { token } = await seedWithToken(7002);
    const res = await handleUploadRequest(
      request(JSON.stringify(payload(7002)), { authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(415);
  });

  it("rejects a bad token with 401", async () => {
    const res = await handleUploadRequest(
      request(gz(payload(7003)), { "content-encoding": "gzip", authorization: "Bearer ftk_nope" }),
      deps,
    );
    expect(res.status).toBe(401);
  });

  it("rejects repositoryId mismatch with 403 and ingests nothing", async () => {
    const { repoId, token } = await seedWithToken(7004);
    const res = await handleUploadRequest(
      request(gz(payload(9999)), { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "repository mismatch" });
    const [{ n }] = await db.select({ n: count() }).from(schema.runs).where(eq(schema.runs.repoId, repoId));
    expect(n).toBe(0);
  });

  it("rejects an invalid sha with 400 and issues", async () => {
    const { token } = await seedWithToken(7005);
    const res = await handleUploadRequest(
      request(gz(payload(7005, "xyz")), { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects invalid gzip with 400", async () => {
    const { token } = await seedWithToken(7006);
    const res = await handleUploadRequest(
      request(Buffer.from("not gzip"), { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid gzip body" });
  });

  it("rejects non-JSON with 400", async () => {
    const { token } = await seedWithToken(7007);
    const res = await handleUploadRequest(
      request(gzipSync("{nope"), { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(400);
  });

  it("rejects an oversized Content-Length with 413 without reading", async () => {
    const res = await handleUploadRequest(
      request(Buffer.from("x"), {
        "content-encoding": "gzip",
        "content-length": String(51 * 1024 * 1024),
        authorization: "Bearer ftk_x",
      }),
      deps,
    );
    expect(res.status).toBe(413);
  });

  it("enforces the cap while streaming when Content-Length is absent", async () => {
    const { token } = await seedWithToken(7008);
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ >= 60) return controller.close();
        controller.enqueue(chunk);
      },
    });
    const req = new Request("http://localhost/api/v1/uploads", {
      method: "POST",
      body: stream,
      headers: { "content-encoding": "gzip", authorization: `Bearer ${token}` },
      // @ts-expect-error required by Node fetch for stream bodies
      duplex: "half",
    });
    const res = await handleUploadRequest(req, deps);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(60);
  });

  it("rejects a gzip bomb with 413", async () => {
    const { token } = await seedWithToken(7009);
    const bomb = gzipSync(Buffer.alloc(260 * 1024 * 1024));
    const res = await handleUploadRequest(
      request(bomb, { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
      deps,
    );
    expect(res.status).toBe(413);
  });

  it("returns 500 without leaking details when ingest fails", async () => {
    const { token } = await seedWithToken(7010);
    const failing: JobQueue = {
      send: async () => {
        throw new Error("secret-detail");
      },
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await handleUploadRequest(
        request(gz(payload(7010)), { "content-encoding": "gzip", authorization: `Bearer ${token}` }),
        { ...deps, queue: failing },
      );
      expect(res.status).toBe(500);
      const text = JSON.stringify(await res.json());
      expect(text).toContain("internal error");
      expect(text).not.toContain("secret-detail");
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("returns 500 when the JWKS cannot be fetched", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const jwt = await new SignJWT({ repository_id: "7011" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer("https://token.actions.githubusercontent.com")
      .setAudience(deps.audience)
      .setExpirationTime("5m")
      .sign(privateKey);
    const jwks = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof deps.jwks;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await handleUploadRequest(
        request(gz(payload(7011)), { "content-encoding": "gzip", authorization: `Bearer ${jwt}` }),
        { ...deps, jwks },
      );
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
  });
});
