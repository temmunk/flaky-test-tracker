// Seeds an installation + repo for the given github_repo_id and prints a fresh ftk_ API token.
// Usage: tsx scripts/create-dev-repo.ts <github_repo_id>
import { createDb, schema } from "../packages/db/src/index.ts";
import { generateApiToken } from "../apps/web/src/server/auth.ts";

const githubRepoId = Number(process.argv[2]);
if (!Number.isSafeInteger(githubRepoId) || githubRepoId <= 0) {
  console.error("usage: create-dev-repo.ts <github_repo_id>");
  process.exit(2);
}

const { db, close } = createDb(process.env.FLAKY_DATABASE_URL ?? "postgres://flaky:flaky@localhost:5432/flaky");
try {
  const [installation] = await db
    .insert(schema.installations)
    .values({ githubInstallationId: githubRepoId, accountLogin: "acme", accountType: "Organization" })
    .returning();
  const [repo] = await db
    .insert(schema.repos)
    .values({ installationId: installation!.id, githubRepoId, fullName: "acme/demo", defaultBranch: "main" })
    .returning();
  const { token, hash } = generateApiToken();
  await db.insert(schema.repoTokens).values({ repoId: repo!.id, tokenHash: hash });
  console.log(token);
} finally {
  await close();
}
