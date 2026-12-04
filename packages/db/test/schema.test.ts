import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { quarantine, tests } from "../src/index.js";
import { createTestDb, seedRepo } from "./helpers.js";

describe("schema", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.close();
  });

  it("seedRepo returns ids", async () => {
    const ids = await seedRepo(t.db);
    expect(ids.installationId).toBeGreaterThan(0);
    expect(ids.repoId).toBeGreaterThan(0);
  });

  it("rejects duplicate (repo_id, identity_hash) tests", async () => {
    const { repoId } = await seedRepo(t.db);
    const row = { repoId, identityHash: "h", framework: "junit", suite: "s", name: "n" };
    await t.db.insert(tests).values(row);
    await expect(t.db.insert(tests).values(row)).rejects.toThrow();
  });

  it("rejects two active quarantine rows for one test", async () => {
    const { repoId } = await seedRepo(t.db);
    const [test] = await t.db
      .insert(tests)
      .values({ repoId, identityHash: "q", framework: "junit", suite: "s", name: "n" })
      .returning();
    const q = { testId: test!.id, repoId, active: true, source: "auto" };
    await t.db.insert(quarantine).values(q);
    await expect(t.db.insert(quarantine).values(q)).rejects.toThrow();
    await t.db.insert(quarantine).values({ ...q, active: false });
    expect(await t.db.execute(sql`select 1`)).toBeDefined();
  });
});
