import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { testIdentity, type NormalizedTestResult, type UploadPayload } from "@flaky/core";
import { schema, type Db } from "@flaky/db";
import { createTestDb, seedRepo } from "@flaky/db/testing";
import { ingestUpload, UploadConflictError, type JobName, type JobQueue } from "../src/server/ingest";

let db: Db;
let close: () => Promise<void>;
let runCounter = 0;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});

class FakeQueue implements JobQueue {
  calls: { name: JobName; data: Record<string, unknown> }[] = [];
  async send(name: JobName, data: Record<string, unknown>) {
    this.calls.push({ name, data });
  }
}

const result = (name: string, status: NormalizedTestResult["status"], suite = "S"): NormalizedTestResult => ({
  framework: "junit",
  suite,
  name,
  status,
  durationMs: 5,
  ...(status === "fail" ? { failureMessage: "boom" } : {}),
});

function payload(
  results: NormalizedTestResult[],
  ctx: Partial<UploadPayload["context"]> = {},
): UploadPayload {
  return {
    version: 1,
    context: {
      repository: "o/r",
      repositoryId: 1,
      sha: "a".repeat(40),
      branch: "feature/x",
      prNumber: null,
      workflow: "ci",
      job: "test",
      matrix: "",
      runId: ++runCounter,
      runAttempt: 1,
      ...ctx,
    },
    results,
  };
}

async function quarantineTest(repoId: number, r: NormalizedTestResult) {
  const hash = testIdentity(r);
  let [t] = await db
    .select()
    .from(schema.tests)
    .where(and(eq(schema.tests.repoId, repoId), eq(schema.tests.identityHash, hash)));
  if (!t) {
    [t] = await db
      .insert(schema.tests)
      .values({ repoId, identityHash: hash, framework: r.framework, suite: r.suite, name: r.name })
      .returning();
  }
  await db.insert(schema.quarantine).values({ testId: t!.id, repoId, source: "manual" });
}

describe("ingestUpload", () => {
  it("fails when an unquarantined test fails, listing both groups", async () => {
    const { repoId } = await seedRepo(db);
    await quarantineTest(repoId, result("a", "fail"));
    const q = new FakeQueue();
    const v = await ingestUpload(db, q, repoId, payload([result("a", "fail"), result("b", "fail"), result("c", "pass")]));
    expect(v.verdict).toBe("fail");
    expect(v.quarantined).toHaveLength(1);
    expect(v.quarantined[0]!.name).toBe("a");
    expect(v.unquarantined).toHaveLength(1);
    expect(v.unquarantined[0]!.name).toBe("b");
    expect(v.totals).toEqual({ tests: 3, failures: 2 });
    expect(v.runId).toMatch(/^\d+$/);
  });

  it("passes when all failures are quarantined", async () => {
    const { repoId } = await seedRepo(db);
    await quarantineTest(repoId, result("a", "fail"));
    const v = await ingestUpload(db, new FakeQueue(), repoId, payload([result("a", "fail"), result("c", "pass")]));
    expect(v.verdict).toBe("pass");
    expect(v.quarantined).toHaveLength(1);
    expect(v.unquarantined).toHaveLength(0);
  });

  it("passes with no failures and reports totals", async () => {
    const { repoId } = await seedRepo(db);
    const v = await ingestUpload(db, new FakeQueue(), repoId, payload([result("a", "pass"), result("b", "skip")]));
    expect(v).toMatchObject({ verdict: "pass", totals: { tests: 2, failures: 0 }, quarantined: [], unquarantined: [] });
  });

  it("is idempotent", async () => {
    const { repoId } = await seedRepo(db);
    const q = new FakeQueue();
    const p = payload([result("a", "fail"), result("b", "pass")], { prNumber: 7 });
    const first = await ingestUpload(db, q, repoId, p);
    const callsAfterFirst = q.calls.length;
    const countRows = async () => (await db.select().from(schema.testResults).where(eq(schema.testResults.repoId, repoId))).length;
    const rows = await countRows();
    const second = await ingestUpload(db, q, repoId, p);
    expect(second).toEqual(first);
    expect(await countRows()).toBe(rows);
    expect(q.calls.length).toBe(callsAfterFirst);
    expect(q.calls.filter((c) => c.name === "rescore")).toHaveLength(1);
    expect(q.calls.filter((c) => c.name === "check-run")).toHaveLength(1);
    expect(q.calls.filter((c) => c.name === "pr-comment")).toHaveLength(1);
  });

  it("idempotent re-upload uses current quarantine state", async () => {
    const { repoId } = await seedRepo(db);
    const p = payload([result("a", "fail")]);
    const first = await ingestUpload(db, new FakeQueue(), repoId, p);
    expect(first.verdict).toBe("fail");
    await quarantineTest(repoId, result("a", "fail"));
    const second = await ingestUpload(db, new FakeQueue(), repoId, p);
    expect(second.verdict).toBe("pass");
    expect(second.quarantined).toHaveLength(1);
  });

  it("rejects a conflicting re-upload under the same key and stores nothing from it", async () => {
    const { repoId } = await seedRepo(db);
    const q = new FakeQueue();
    const first = payload([result("a", "pass"), result("b", "pass")]);
    expect((await ingestUpload(db, q, repoId, first)).verdict).toBe("pass");
    const callsAfterFirst = q.calls.length;
    const second = { ...first, results: [result("a", "pass"), result("b", "fail"), result("new", "fail")] };
    await expect(ingestUpload(db, q, repoId, second)).rejects.toBeInstanceOf(UploadConflictError);
    const rows = await db.select().from(schema.testResults).where(eq(schema.testResults.repoId, repoId));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "pass")).toBe(true);
    const tests = await db.select().from(schema.tests).where(eq(schema.tests.repoId, repoId));
    expect(tests.map((t) => t.name).sort()).toEqual(["a", "b"]);
    expect(q.calls.length).toBe(callsAfterFirst);
  });

  it("stores the payload digest on the run", async () => {
    const { repoId } = await seedRepo(db);
    await ingestUpload(db, new FakeQueue(), repoId, payload([result("a", "pass")]));
    const [run] = await db.select().from(schema.runs).where(eq(schema.runs.repoId, repoId));
    expect(run!.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a pass in another report does not clear a failure (server verdict)", async () => {
    const { repoId } = await seedRepo(db);
    const v = await ingestUpload(
      db,
      new FakeQueue(),
      repoId,
      payload([
        { ...result("a", "fail"), report: "one.xml" },
        { ...result("a", "pass"), report: "two.xml" },
      ]),
    );
    expect(v.verdict).toBe("fail");
    expect(v.unquarantined.map((f) => f.name)).toEqual(["a"]);
  });

  it("does not list a rerun-pass test, and stores both rows", async () => {
    const { repoId } = await seedRepo(db);
    const v = await ingestUpload(db, new FakeQueue(), repoId, payload([result("a", "fail"), result("a", "pass")]));
    expect(v.verdict).toBe("pass");
    expect(v.quarantined).toHaveLength(0);
    expect(v.unquarantined).toHaveLength(0);
    expect(v.totals).toEqual({ tests: 1, failures: 0 });
    const rows = await db.select().from(schema.testResults).where(eq(schema.testResults.repoId, repoId));
    expect(rows).toHaveLength(2);
  });

  it("sets seen_on_default_branch only for passes on the default branch", async () => {
    const { repoId } = await seedRepo(db, { defaultBranch: "main" });
    await ingestUpload(db, new FakeQueue(), repoId, payload([result("m", "pass"), result("f", "fail")], { branch: "main" }));
    await ingestUpload(db, new FakeQueue(), repoId, payload([result("x", "pass")], { branch: "feature/x" }));
    const seen = async (name: string) =>
      (await db.select().from(schema.tests).where(and(eq(schema.tests.repoId, repoId), eq(schema.tests.name, name))))[0]!
        .seenOnDefaultBranch;
    expect(await seen("m")).toBe(true);
    expect(await seen("f")).toBe(false);
    expect(await seen("x")).toBe(false);
  });

  it("ignores quarantine of the same test in another repo", async () => {
    const { repoId } = await seedRepo(db);
    const { repoId: other } = await seedRepo(db);
    await quarantineTest(other, result("a", "fail"));
    const v = await ingestUpload(db, new FakeQueue(), repoId, payload([result("a", "fail")]));
    expect(v.verdict).toBe("fail");
    expect(v.quarantined).toHaveLength(0);
  });

  it("ignores released quarantine", async () => {
    const { repoId } = await seedRepo(db);
    await quarantineTest(repoId, result("a", "fail"));
    await db.update(schema.quarantine).set({ active: false }).where(eq(schema.quarantine.repoId, repoId));
    const v = await ingestUpload(db, new FakeQueue(), repoId, payload([result("a", "fail")]));
    expect(v.verdict).toBe("fail");
  });

  it("enqueues rescore and check-run, and pr-comment only with a PR", async () => {
    const { repoId } = await seedRepo(db);
    const q1 = new FakeQueue();
    await ingestUpload(db, q1, repoId, payload([result("a", "pass")], { sha: "b".repeat(40) }));
    expect(q1.calls.map((c) => c.name).sort()).toEqual(["check-run", "rescore"]);
    expect(q1.calls.find((c) => c.name === "check-run")!.data).toEqual({ repoId, sha: "b".repeat(40), workflow: "ci" });
    const rescore = q1.calls.find((c) => c.name === "rescore")!.data;
    expect(rescore.repoId).toBe(repoId);
    expect(rescore.testIds).toHaveLength(1);

    const q2 = new FakeQueue();
    await ingestUpload(db, q2, repoId, payload([result("a", "pass")], { prNumber: 12 }));
    expect(q2.calls.map((c) => c.name).sort()).toEqual(["check-run", "pr-comment", "rescore"]);
    expect(q2.calls.find((c) => c.name === "pr-comment")!.data).toEqual({ repoId, prNumber: 12 });
  });

  it("handles uploads larger than one insert chunk", async () => {
    const { repoId } = await seedRepo(db);
    const rs = Array.from({ length: 2500 }, (_, i) => result(`t${i}`, "pass"));
    const v = await ingestUpload(db, new FakeQueue(), repoId, payload(rs));
    expect(v.totals.tests).toBe(2500);
    const rows = await db.select().from(schema.testResults).where(eq(schema.testResults.repoId, repoId));
    expect(rows).toHaveLength(2500);
  });

  it("handles concurrent identical uploads exactly once", async () => {
    const { repoId } = await seedRepo(db);
    const q = new FakeQueue();
    const p = payload([result("a", "fail"), result("b", "pass")], { prNumber: 3 });
    const [v1, v2] = await Promise.all([ingestUpload(db, q, repoId, p), ingestUpload(db, q, repoId, p)]);
    expect(v1).toEqual(v2);
    const rows = await db.select().from(schema.testResults).where(eq(schema.testResults.repoId, repoId));
    expect(rows).toHaveLength(2);
    for (const name of ["rescore", "check-run", "pr-comment"]) {
      expect(q.calls.filter((c) => c.name === name)).toHaveLength(1);
    }
  });

  it("handles concurrent different runs with the same new tests in reversed order", async () => {
    const { repoId } = await seedRepo(db, { defaultBranch: "main" });
    const rs = Array.from({ length: 50 }, (_, i) => result(`n${i}`, "pass"));
    const [v1, v2] = await Promise.all([
      ingestUpload(db, new FakeQueue(), repoId, payload(rs, { branch: "main" })),
      ingestUpload(db, new FakeQueue(), repoId, payload([...rs].reverse(), { branch: "main" })),
    ]);
    expect(v1.verdict).toBe("pass");
    expect(v2.verdict).toBe("pass");
    const tests = await db.select().from(schema.tests).where(eq(schema.tests.repoId, repoId));
    expect(tests).toHaveLength(50);
  });
});
