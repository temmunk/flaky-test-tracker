import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { createDb, type Db } from "../src/client.js";
import { installations, repos } from "../src/schema.js";

const DATABASE_URL = process.env.FLAKY_DATABASE_URL ?? "postgres://flaky:flaky@localhost:5432/flaky";
const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

/** Fresh, isolated schema `test_<random>` with all migrations applied; dropped on close(). */
export async function createTestDb(): Promise<{ db: Db; close(): Promise<void> }> {
  const schemaName = `test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create schema "${schemaName}"`);
  const { db, close: closeDb } = createDb(DATABASE_URL, { searchPath: schemaName });
  try {
    await migrate(db, { migrationsFolder, migrationsSchema: schemaName });
  } catch (err) {
    await closeDb();
    await admin.unsafe(`drop schema "${schemaName}" cascade`);
    await admin.end();
    throw err;
  }
  return {
    db,
    async close() {
      await closeDb();
      await admin.unsafe(`drop schema "${schemaName}" cascade`);
      await admin.end();
    },
  };
}

let counter = 0;

export async function seedRepo(
  db: Db,
  opts: { githubRepoId?: number; defaultBranch?: string; suspended?: boolean } = {},
): Promise<{ installationId: number; repoId: number }> {
  const n = ++counter * 1000 + Math.floor(Math.random() * 1000);
  const [inst] = await db
    .insert(installations)
    .values({
      githubInstallationId: n,
      accountLogin: `acct-${n}`,
      accountType: "Organization",
      suspendedAt: opts.suspended ? new Date() : null,
    })
    .returning({ id: installations.id });
  const githubRepoId = opts.githubRepoId ?? n;
  const [repo] = await db
    .insert(repos)
    .values({
      installationId: inst!.id,
      githubRepoId,
      fullName: `acct-${n}/repo-${githubRepoId}`,
      defaultBranch: opts.defaultBranch ?? "main",
    })
    .returning({ id: repos.id });
  return { installationId: inst!.id, repoId: repo!.id };
}
