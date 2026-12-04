// Inserts an active manual quarantine row for a test, looked up by (github_repo_id, test name).
// Usage: tsx scripts/quarantine-test.ts <github_repo_id> <test name>
import { createDb, schema } from "../packages/db/src/index.ts";

const githubRepoId = Number(process.argv[2]);
const testName = process.argv[3];
if (!Number.isSafeInteger(githubRepoId) || !testName) {
  console.error("usage: quarantine-test.ts <github_repo_id> <test name>");
  process.exit(2);
}

const { db, close } = createDb(process.env.FLAKY_DATABASE_URL ?? "postgres://flaky:flaky@localhost:5432/flaky");
try {
  const repo = await db.query.repos.findFirst({ where: (t, { eq }) => eq(t.githubRepoId, githubRepoId) });
  if (!repo) throw new Error(`repo ${githubRepoId} not found`);
  const test = await db.query.tests.findFirst({
    where: (t, { and, eq }) => and(eq(t.repoId, repo.id), eq(t.name, testName)),
  });
  if (!test) throw new Error(`test "${testName}" not found for repo ${githubRepoId}`);
  await db.insert(schema.quarantine).values({ testId: test.id, repoId: repo.id, active: true, source: "manual" });
  console.log(`quarantined test ${test.id} (${testName})`);
} finally {
  await close();
}
