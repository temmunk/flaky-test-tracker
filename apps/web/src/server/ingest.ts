import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  failingTests,
  testIdentity,
  type FailureRef,
  type NormalizedTestResult,
  type UploadPayload,
  type VerdictResponse,
} from "@flaky/core";
import { schema, type Db } from "@flaky/db";
import type { JobQueue } from "./queue";

export type { JobName, JobQueue } from "./queue";

// Postgres allows 65535 bind parameters per statement; stay far below it.
const CHUNK = 1000;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Outcome = { verdict: VerdictResponse; created: { testIds: number[] } | null };

/** Another upload with different results already used this (run, attempt, job, matrix) key. */
export class UploadConflictError extends Error {
  override name = "UploadConflictError";
  constructor() {
    super("upload key conflict: another upload already used this run/attempt/job/matrix");
  }
}

/** sha256 hex of the canonical JSON of the (zod-parsed) results: same input, same digest. */
export function payloadDigest(results: NormalizedTestResult[]): string {
  return createHash("sha256").update(JSON.stringify(results)).digest("hex");
}

export async function ingestUpload(
  db: Db,
  queue: JobQueue,
  repoId: number,
  payload: UploadPayload,
): Promise<VerdictResponse> {
  const { context } = payload;
  const { verdict, created } = await db.transaction((tx) => ingestInTransaction(tx, repoId, payload));

  if (created) {
    await queue.send("rescore", { repoId, testIds: created.testIds });
    await queue.send("check-run", { repoId, sha: context.sha, workflow: context.workflow });
    if (context.prNumber !== null) await queue.send("pr-comment", { repoId, prNumber: context.prNumber });
  }
  return verdict;
}

async function ingestInTransaction(tx: Tx, repoId: number, payload: UploadPayload): Promise<Outcome> {
  const { context, results } = payload;

  // Dedupe tests within the payload; the first occurrence supplies the metadata.
  const byHash = new Map<string, NormalizedTestResult>();
  const hashes = results.map((r) => testIdentity(r));
  results.forEach((r, i) => {
    if (!byHash.has(hashes[i]!)) byHash.set(hashes[i]!, r);
  });
  // The verdict always comes from this payload's failures, never from previously stored results.
  const failures = failingTests(results);
  const digest = payloadDigest(results);

  const inserted = await tx
    .insert(schema.runs)
    .values({
      repoId,
      sha: context.sha,
      branch: context.branch,
      prNumber: context.prNumber,
      workflow: context.workflow,
      job: context.job,
      matrix: context.matrix,
      githubRunId: context.runId,
      runAttempt: context.runAttempt,
      totalTests: byHash.size,
      totalFailures: failures.length,
      payloadSha256: digest,
    })
    .onConflictDoNothing()
    .returning({ id: schema.runs.id });

  if (inserted.length === 0) {
    const [existing] = await tx
      .select({ id: schema.runs.id, payloadSha256: schema.runs.payloadSha256 })
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.repoId, repoId),
          eq(schema.runs.githubRunId, context.runId),
          eq(schema.runs.runAttempt, context.runAttempt),
          eq(schema.runs.job, context.job),
          eq(schema.runs.matrix, context.matrix),
        ),
      );
    if (!existing || existing.payloadSha256 !== digest) throw new UploadConflictError();
    // Idempotent replay: nothing is written or enqueued; quarantine state is read fresh.
    const testIdByHash = await existingTestIds(tx, repoId, failures);
    return { verdict: await buildVerdict(tx, repoId, existing.id, byHash.size, failures, testIdByHash), created: null };
  }
  const runId = inserted[0]!.id;

  const testIdByHash = new Map<string, number>();
  // Sort so concurrent transactions lock overlapping new rows in the same order (avoids deadlocks).
  const sortedTests = [...byHash.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const batch of chunks(sortedTests)) {
    await tx
      .insert(schema.tests)
      .values(
        batch.map(([identityHash, r]) => ({
          repoId,
          identityHash,
          framework: r.framework,
          suite: r.suite,
          name: r.name,
          file: r.file ?? null,
        })),
      )
      .onConflictDoNothing();
    const rows = await tx
      .select({ id: schema.tests.id, identityHash: schema.tests.identityHash })
      .from(schema.tests)
      .where(and(eq(schema.tests.repoId, repoId), inArray(schema.tests.identityHash, batch.map(([h]) => h))));
    for (const row of rows) testIdByHash.set(row.identityHash, row.id);
  }

  for (const batch of chunks(results.map((r, i) => ({ r, hash: hashes[i]! })))) {
    await tx.insert(schema.testResults).values(
      batch.map(({ r, hash }) => ({
        runId,
        testId: testIdByHash.get(hash)!,
        repoId,
        status: r.status,
        durationMs: r.durationMs,
        failureMessage: r.failureMessage ?? null,
      })),
    );
  }

  const [repo] = await tx
    .select({ defaultBranch: schema.repos.defaultBranch })
    .from(schema.repos)
    .where(eq(schema.repos.id, repoId));
  if (repo && repo.defaultBranch === context.branch) {
    // Numeric order for the same lock-ordering reason as the tests upsert above.
    const passedIds = [...new Set(results.flatMap((r, i) => (r.status === "pass" ? [testIdByHash.get(hashes[i]!)!] : [])))].sort(
      (a, b) => a - b,
    );
    for (const batch of chunks(passedIds)) {
      await tx
        .update(schema.tests)
        .set({ seenOnDefaultBranch: true })
        .where(and(eq(schema.tests.repoId, repoId), inArray(schema.tests.id, batch)));
    }
  }

  const verdict = await buildVerdict(tx, repoId, runId, byHash.size, failures, testIdByHash);
  return { verdict, created: { testIds: [...testIdByHash.values()] } };
}

async function existingTestIds(tx: Tx, repoId: number, failures: NormalizedTestResult[]): Promise<Map<string, number>> {
  const testIdByHash = new Map<string, number>();
  const hashes = [...new Set(failures.map((f) => testIdentity(f)))];
  for (const batch of chunks(hashes)) {
    const rows = await tx
      .select({ id: schema.tests.id, identityHash: schema.tests.identityHash })
      .from(schema.tests)
      .where(and(eq(schema.tests.repoId, repoId), inArray(schema.tests.identityHash, batch)));
    for (const row of rows) testIdByHash.set(row.identityHash, row.id);
  }
  // Same digest means the first upload stored these tests; anything else is corrupt state.
  if (testIdByHash.size !== hashes.length) throw new Error("replayed upload references unknown tests");
  return testIdByHash;
}

async function buildVerdict(
  tx: Tx,
  repoId: number,
  runId: number,
  totalTests: number,
  failures: NormalizedTestResult[],
  testIdByHash: Map<string, number>,
): Promise<VerdictResponse> {
  const failureIds = failures.map((f) => testIdByHash.get(testIdentity(f))!);
  const quarantinedIds = new Set<number>();
  if (failureIds.length > 0) {
    for (const batch of chunks(failureIds)) {
      const rows = await tx
        .select({ testId: schema.quarantine.testId })
        .from(schema.quarantine)
        .where(
          and(
            eq(schema.quarantine.repoId, repoId),
            eq(schema.quarantine.active, true),
            inArray(schema.quarantine.testId, batch),
          ),
        );
      for (const row of rows) quarantinedIds.add(row.testId);
    }
  }

  const quarantined: FailureRef[] = [];
  const unquarantined: FailureRef[] = [];
  failures.forEach((f, i) => {
    const id = failureIds[i]!;
    (quarantinedIds.has(id) ? quarantined : unquarantined).push({ testId: String(id), suite: f.suite, name: f.name });
  });

  return {
    runId: String(runId),
    totals: { tests: totalTests, failures: failures.length },
    quarantined,
    unquarantined,
    verdict: unquarantined.length > 0 ? "fail" : "pass",
  };
}
