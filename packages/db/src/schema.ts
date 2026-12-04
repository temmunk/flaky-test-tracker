import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  unique,
  primaryKey,
} from "drizzle-orm/pg-core";

const id = () => bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity();
const fk = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export type RepoSettings = {
  autoQuarantine: boolean;
  threshold: number;
  minFlakyCommits: number;
  commentEnabled: boolean;
  windowDays: number;
  brokenStreak: number;
};

export const DEFAULT_REPO_SETTINGS: RepoSettings = {
  autoQuarantine: true,
  threshold: 0.05,
  minFlakyCommits: 2,
  commentEnabled: true,
  windowDays: 14,
  brokenStreak: 5,
};

export const installations = pgTable("installations", {
  id: id(),
  githubInstallationId: bigint("github_installation_id", { mode: "number" }).notNull().unique(),
  accountLogin: text("account_login").notNull(),
  accountType: text("account_type").notNull(),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  plan: text("plan").notNull().default("free"),
  createdAt: createdAt(),
});

export const repos = pgTable("repos", {
  id: id(),
  installationId: fk("installation_id").notNull().references(() => installations.id),
  githubRepoId: bigint("github_repo_id", { mode: "number" }).notNull().unique(),
  fullName: text("full_name").notNull(),
  defaultBranch: text("default_branch").notNull(),
  settings: jsonb("settings").$type<RepoSettings>().notNull().default(DEFAULT_REPO_SETTINGS),
  createdAt: createdAt(),
});

export const repoTokens = pgTable("repo_tokens", {
  id: id(),
  repoId: fk("repo_id").notNull().references(() => repos.id),
  tokenHash: text("token_hash").notNull().unique(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const tests = pgTable(
  "tests",
  {
    id: id(),
    repoId: fk("repo_id").notNull().references(() => repos.id),
    identityHash: text("identity_hash").notNull(),
    framework: text("framework").notNull(),
    suite: text("suite").notNull(),
    name: text("name").notNull(),
    file: text("file"),
    status: text("status").notNull().default("active"), // active | broken
    seenOnDefaultBranch: boolean("seen_on_default_branch").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [unique("tests_repo_identity_uq").on(t.repoId, t.identityHash)],
);

export const runs = pgTable(
  "runs",
  {
    id: id(),
    repoId: fk("repo_id").notNull().references(() => repos.id),
    sha: text("sha").notNull(),
    branch: text("branch"),
    prNumber: integer("pr_number"),
    workflow: text("workflow"),
    job: text("job").notNull(),
    matrix: text("matrix").notNull().default(""),
    githubRunId: bigint("github_run_id", { mode: "number" }).notNull(),
    runAttempt: integer("run_attempt").notNull(),
    totalTests: integer("total_tests").notNull().default(0),
    totalFailures: integer("total_failures").notNull().default(0),
    /** sha256 hex of the uploaded results; tells an idempotent replay from a conflicting re-upload. */
    payloadSha256: text("payload_sha256").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    unique("runs_idempotency_uq").on(t.repoId, t.githubRunId, t.runAttempt, t.job, t.matrix),
    index("runs_repo_sha_idx").on(t.repoId, t.sha),
  ],
);

export const testResults = pgTable(
  "test_results",
  {
    id: id(),
    runId: fk("run_id").notNull().references(() => runs.id),
    testId: fk("test_id").notNull().references(() => tests.id),
    repoId: fk("repo_id").notNull().references(() => repos.id),
    status: text("status").notNull(),
    durationMs: integer("duration_ms"),
    failureMessage: text("failure_message"),
    createdAt: createdAt(),
  },
  (t) => [index("test_results_test_created_idx").on(t.testId, t.createdAt)],
);

export const testStats = pgTable("test_stats", {
  id: id(),
  testId: fk("test_id").notNull().unique().references(() => tests.id),
  repoId: fk("repo_id").notNull().references(() => repos.id),
  runs: integer("runs").notNull().default(0),
  failures: integer("failures").notNull().default(0),
  flakyCommits: integer("flaky_commits").notNull().default(0),
  lastFailedAt: timestamp("last_failed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
});

export const quarantine = pgTable(
  "quarantine",
  {
    id: id(),
    testId: fk("test_id").notNull().references(() => tests.id),
    repoId: fk("repo_id").notNull().references(() => repos.id),
    active: boolean("active").notNull().default(true),
    source: text("source").notNull(), // auto | manual | system
    reason: text("reason"),
    createdBy: text("created_by"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("quarantine_one_active_per_test_uq").on(t.testId).where(sql`${t.active}`),
  ],
);

export const quarantineEvents = pgTable("quarantine_events", {
  id: id(),
  quarantineId: fk("quarantine_id").notNull().references(() => quarantine.id),
  action: text("action").notNull(),
  actor: text("actor"),
  reason: text("reason"),
  createdAt: createdAt(),
});

export const dailyRollups = pgTable(
  "daily_rollups",
  {
    repoId: fk("repo_id").notNull().references(() => repos.id),
    day: date("day").notNull(),
    totalRuns: integer("total_runs").notNull().default(0),
    totalResults: integer("total_results").notNull().default(0),
    totalFailures: integer("total_failures").notNull().default(0),
    flakyTests: integer("flaky_tests").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.day] })],
);
