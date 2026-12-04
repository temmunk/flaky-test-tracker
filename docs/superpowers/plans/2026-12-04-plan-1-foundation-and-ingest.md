# Flaky Tracker — Plan 1: Foundation & Ingest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A customer CI job can run the GitHub Action, which parses JUnit/TestNG/Cucumber results, uploads them (OIDC or API token) to our service, which stores the history and returns a quarantine-aware verdict that decides the job's exit code.

**Architecture:** pnpm monorepo. `packages/core` holds the pure, shared pieces (zod upload schema, three parsers, test identity, failure classification) used by both the Action and the server. `packages/db` holds the Drizzle schema. `apps/web` is a Next.js app whose upload route is a thin wrapper over testable service functions (`authenticateUpload`, `ingestUpload`). `action/` is a bundled JS Action.

**Tech Stack:** Node 24, pnpm 9 workspaces, TypeScript 5 (strict), vitest, zod, fast-xml-parser, Drizzle ORM + postgres.js, drizzle-kit, Next.js (App Router), jose, pg-boss (producer only), @actions/core, @actions/github, @actions/glob, @vercel/ncc, Postgres 17 via docker compose.

**Spec:** `docs/superpowers/specs/2026-12-04-flaky-test-tracker-design.md`

**Later plans (not here):** Plan 2 worker (scoring, auto-quarantine/release, broken detection, rollups, retention, rate limiting), Plan 3 GitHub App (webhooks, Check Run, PR comment), Plan 4 dashboard (auth, pages, API-token creation UI).

## Global Constraints

- Upload formats: JUnit XML, TestNG XML, Cucumber JSON — no others.
- Test identity = sha256 hex of `framework + "\0" + suite + "\0" + name`; parametrized variants are distinct tests.
- `failureMessage` truncated to 4096 characters.
- Upload body: gzip JSON, max 50 MB compressed (decompressed cap 250 MB — plan's call).
- Upload idempotent on `(repo, runId, runAttempt, job, matrix)`.
- OIDC: issuer `https://token.actions.githubusercontent.com`, audience = `PUBLIC_URL` env, `repository_id` claim must map to a repo with the App installed (installation not suspended).
- API tokens are prefixed `ftk_`; only their sha256 hash is stored.
- Action fails closed: if upload is impossible, fail iff any test failed; never silently green.
- Fork PRs: Action detects fork, warns, uses plain fail-on-any-failure behavior.
- Action runtime `node24` (spec said node20; GitHub has deprecated node20 runners — plan's call).
- Every DB query in request paths is scoped by `repo_id` derived from authentication, never from the request body.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Test step crashes and writes no reports** (compile error, OOM) → Action must fail, not go green. Covered: Task 10 `decideOutcome` "no result files" and "test step failed but no failing tests" tests.
2. **Upload payload claims a different repo than the token** → 403, nothing stored. Covered: Task 9 test `rejects repositoryId mismatch`.
3. **Same job re-uploaded (Action step re-run)** → no duplicate rows, same verdict. Covered: Task 8 test `is idempotent`.
4. **Surefire rerun: a test fails then passes in the same run** → it is *not* a failing test for the verdict, but both attempts are stored as evidence. Covered: Task 3 flakyFailure fixture + Task 2 `failingTests` test.
5. **Malformed or huge report file** (truncated XML, 0-byte file, non-report XML matched by glob) → Action warns and skips that file; if *no* file parses, fail. Covered: Task 5 `parseReport` throws `ReportParseError`; Task 10 "no result file could be parsed" and Task 11 "one unparseable file" tests.

---

## File Structure

```
package.json, pnpm-workspace.yaml, tsconfig.base.json, vitest.workspace.ts, .gitignore, .nvmrc
docker-compose.yml                       postgres:17 on 5432, db flaky / user flaky / pw flaky
.github/workflows/ci.yml                 install, typecheck, test (with postgres service)
packages/core/src/
  schema.ts        zod: TestStatus, Framework, NormalizedTestResult, UploadContext, UploadPayload, VerdictResponse
  identity.ts      testIdentity(), truncateMessage()
  classify.ts      failingTests()
  detect.ts        detectFormat()
  parsers/junit.ts, parsers/testng.ts, parsers/cucumber.ts, parsers/index.ts (parseReport, ReportParseError)
  index.ts         re-exports
packages/core/test/  *.test.ts + fixtures/{junit,testng,cucumber}/*
packages/db/src/schema.ts, src/client.ts, src/index.ts, drizzle.config.ts, drizzle/ (generated)
packages/db/test/helpers.ts            createTestDb(), seedRepo()
apps/web/                               Next.js app
  src/server/auth.ts                    authenticateUpload()
  src/server/ingest.ts                  ingestUpload()
  src/server/queue.ts                   JobQueue interface + pg-boss implementation
  src/app/api/v1/uploads/route.ts       POST handler -> handleUploadRequest()
  src/server/upload-handler.ts          handleUploadRequest() (testable, framework-free)
action/
  action.yml, src/index.ts, src/main.ts (run), src/context.ts, src/decide.ts, src/upload.ts, dist/ (committed)
```

---

### Task 1: Monorepo scaffold

**Files:**
- Create: root `package.json`, `pnpm-workspace.yaml` (`packages/*`, `apps/*`, `action`), `tsconfig.base.json` (strict, `module: NodeNext`, `target: ES2023`), `vitest.workspace.ts`, `.gitignore` (node_modules, dist except `action/dist`, .next, .env*), `.nvmrc` (`24`), `docker-compose.yml`, `.github/workflows/ci.yml`
- Create: `packages/core/package.json` (name `@flaky/core`, `type: module`, exports `./src/index.ts`), `packages/core/tsconfig.json`, `packages/core/src/index.ts`, `packages/core/test/smoke.test.ts`

**Interfaces:**
- Produces: root scripts `pnpm test` (`vitest run`), `pnpm typecheck` (`pnpm -r exec tsc --noEmit`), `pnpm db:up` (`docker compose up -d`). Workspace packages consumed as TS source (no build step) via `"exports": "./src/index.ts"`.

- [ ] **Step 1:** Write `packages/core/test/smoke.test.ts`: `expect(1 + 1).toBe(2)`.
- [ ] **Step 2:** Create the root files and core package; `pnpm install`.
- [ ] **Step 3:** Run `pnpm test` → 1 passed. Run `pnpm typecheck` → exit 0. Run `pnpm db:up` then `docker compose ps` → postgres `healthy` (add a `pg_isready` healthcheck).
- [ ] **Step 4:** CI workflow: on push/PR, Node from `.nvmrc`, `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test` with a `postgres:17` service and `FLAKY_DATABASE_URL=postgres://flaky:flaky@localhost:5432/flaky`.
- [ ] **Step 5:** Commit `chore: scaffold pnpm monorepo`.

---

### Task 2: Core schema, identity, classification

**Files:**
- Create: `packages/core/src/schema.ts`, `src/identity.ts`, `src/classify.ts`; update `src/index.ts`
- Test: `packages/core/test/identity.test.ts`, `test/classify.test.ts`, `test/schema.test.ts`
- Delete: `test/smoke.test.ts`

**Interfaces:**
- Produces (exact):
  ```ts
  export const Framework = z.enum(['junit', 'testng', 'cucumber']);
  export const TestStatus = z.enum(['pass', 'fail', 'error', 'skip']);
  export const NormalizedTestResult = z.object({
    framework: Framework, suite: z.string().max(1024), name: z.string().max(2048),
    file: z.string().max(1024).optional(), status: TestStatus,
    durationMs: z.number().int().nonnegative(), failureMessage: z.string().max(4096).optional(),
  });
  export const UploadContext = z.object({
    repository: z.string(),            // "owner/name"
    repositoryId: z.number().int(), sha: z.string().regex(/^[0-9a-f]{40}$/),
    branch: z.string(), prNumber: z.number().int().nullable(),
    workflow: z.string(), job: z.string(), matrix: z.string().default(''),
    runId: z.number().int(), runAttempt: z.number().int().min(1),
  });
  export const UploadPayload = z.object({ version: z.literal(1), context: UploadContext,
    results: z.array(NormalizedTestResult).max(500_000) });
  export const FailureRef = z.object({ testId: z.string(), suite: z.string(), name: z.string() });
  export const VerdictResponse = z.object({ runId: z.string(), totals: z.object({ tests: z.number(), failures: z.number() }),
    quarantined: z.array(FailureRef), unquarantined: z.array(FailureRef), verdict: z.enum(['pass', 'fail']) });
  // plus `export type X = z.infer<typeof X>` for each
  export function testIdentity(r: { framework: Framework; suite: string; name: string }): string;
  export function truncateMessage(msg: string | undefined): string | undefined; // max 4096 chars
  export function failingTests(results: NormalizedTestResult[]): NormalizedTestResult[];
  ```
- `failingTests`: group by `testIdentity`; a test is failing iff it has ≥1 `fail`/`error` entry and **no** `pass` entry. Return one representative (the last fail/error entry) per failing test.

- [ ] **Step 1: Write failing tests**
  - `testIdentity`: same input → same 64-char hex; differs when framework, suite or name differs; `('a','b\0c')` vs `('a\0b','c')` style collision inputs differ (separator is `\0`, and suite/name containing `\0` is impossible from parsers — assert only the framework/suite/name variations).
  - `truncateMessage`: 5000-char string → length 4096; `undefined` → `undefined`.
  - `failingTests`: `[fail A]` → `[A]`; `[fail A, pass A]` → `[]` (rerun passed); `[error B]` → `[B]`; `[skip C]` → `[]`; `[fail A, fail A]` → one entry.
  - `UploadPayload.parse` rejects a 39-char sha and a `failureMessage` of 4097 chars; `matrix` defaults to `''`.
- [ ] **Step 2:** `pnpm test packages/core` → FAIL (modules missing).
- [ ] **Step 3:** Implement the three files (`node:crypto` `createHash('sha256')`).
- [ ] **Step 4:** `pnpm test packages/core` → PASS.
- [ ] **Step 5:** Commit `feat(core): upload schema, test identity, failure classification`.

---

### Task 3: JUnit parser

**Files:**
- Create: `packages/core/src/parsers/junit.ts`
- Test: `packages/core/test/junit.test.ts`, fixtures `test/fixtures/junit/{basic.xml,nested-suites.xml,surefire-flaky.xml,surefire-rerun-fail.xml,single-testsuite-root.xml}`

**Interfaces:**
- Produces: `export function parseJUnit(xml: string): NormalizedTestResult[]` (framework `'junit'`). Throws `ReportParseError` (defined in Task 5's `parsers/index.ts`; create that file now with just the error class: `export class ReportParseError extends Error {}`).

Rules:
- Root may be `<testsuites>` or `<testsuite>`; suites may nest — walk recursively.
- `suite` = testcase `classname` if present and non-empty, else nearest enclosing `testsuite@name`. `file` = testcase `file` attr, else suite `file` attr, else undefined.
- `durationMs` = `Math.round(parseFloat(time ?? '0') * 1000)`.
- Status: child `<failure>` → `fail`; `<error>` → `error`; `<skipped>` → `skip`; else `pass`. Message = `message` attr, else element text; truncated.
- Surefire reruns: each `<flakyFailure>`/`<flakyError>` child emits an extra `fail`/`error` entry (same identity) **before** the testcase's own entry; each `<rerunFailure>`/`<rerunError>` emits an extra `fail`/`error` entry.
- Use `fast-xml-parser` with `ignoreAttributes: false`, `isArray` for `testsuite`, `testcase`, `flakyFailure`, `flakyError`, `rerunFailure`, `rerunError`. Non-JUnit root → throw `ReportParseError`.

- [ ] **Step 1: Write failing tests** (one per fixture):
  - `basic.xml` (3 cases: pass, failure with message "expected 1 got 2", skipped; time="1.5") → 3 results, statuses `['pass','fail','skip']`, `durationMs` 1500 on the first, `failureMessage === 'expected 1 got 2'`.
  - `nested-suites.xml` (testsuites > testsuite "outer" > testsuite "inner" > testcase without classname) → `suite === 'inner'`.
  - `surefire-flaky.xml` (testcase with 2 `<flakyFailure>`, no failure) → 3 entries `['fail','fail','pass']`, and `failingTests(result)` is `[]`.
  - `surefire-rerun-fail.xml` (testcase with `<failure>` + 2 `<rerunFailure>`) → 3 `fail` entries, `failingTests` length 1.
  - `single-testsuite-root.xml` → parses.
  - `parseJUnit('<html/>')` and `parseJUnit('<testsuite')` (truncated) throw `ReportParseError`.
- [ ] **Step 2:** `pnpm test junit` → FAIL.
- [ ] **Step 3:** Implement `parseJUnit`.
- [ ] **Step 4:** `pnpm test junit` → PASS.
- [ ] **Step 5:** Commit `feat(core): JUnit parser with Surefire rerun support`.

---

### Task 4: TestNG parser

**Files:**
- Create: `packages/core/src/parsers/testng.ts`
- Test: `packages/core/test/testng.test.ts`, fixtures `test/fixtures/testng/{basic.xml,retried.xml,config-methods.xml}`

**Interfaces:**
- Produces: `export function parseTestNG(xml: string): NormalizedTestResult[]` (framework `'testng'`).

Rules: root `<testng-results>` > `suite` > `test` > `class@name` > `test-method`. Skip methods with `is-config="true"`. `suite` = class name; `name` = method `name`, plus ` [` + comma-joined `<params><param><value>` text + `]` when params exist. Status: `PASS`→pass, `FAIL`→fail, `SKIP` with `retried="true"`→fail (retried attempt), other `SKIP`→skip. `durationMs` = `duration-ms` attr. Message = `<exception><message>` text.

- [ ] **Step 1: Write failing tests:** `basic.xml` (PASS, FAIL with exception message "boom", SKIP) → statuses `['pass','fail','skip']`, message `'boom'`; `retried.xml` (same method SKIP retried="true" then PASS) → `['fail','pass']`, `failingTests` `[]`; `config-methods.xml` (`@BeforeMethod` is-config + 1 test) → 1 result; a parametrized method with params `1`,`"a"` → `name === 'adds [1, a]'`; `<testsuite/>` input throws `ReportParseError`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(core): TestNG parser with retry handling`.

---

### Task 5: Cucumber parser, format detection, `parseReport`

**Files:**
- Create: `packages/core/src/parsers/cucumber.ts`, `src/detect.ts`; complete `src/parsers/index.ts`
- Test: `packages/core/test/cucumber.test.ts`, `test/parse-report.test.ts`, fixtures `test/fixtures/cucumber/{basic.json,outline.json}`

**Interfaces:**
- Produces:
  ```ts
  export function parseCucumber(json: string): NormalizedTestResult[];
  export function detectFormat(content: string): Framework | null;
  export function parseReport(content: string, format?: Framework): NormalizedTestResult[]; // throws ReportParseError
  export class ReportParseError extends Error {}
  ```

Cucumber rules: input is an array of features; each `element` with `type === 'scenario'` (skip `background`) is one test. `suite` = feature `name`; `file` = feature `uri`; `name` = scenario `name`, and when several elements in one feature share a name, suffix ` #k` (1-based occurrence order) on **all** of them (outline examples). Status from steps (+ `before`/`after` hooks): any `failed` → fail; else any `undefined`/`pending`/`skipped` → skip; else pass. `durationMs` = sum of step `result.duration` nanoseconds / 1e6, rounded. Message = first failed step's `error_message`.

`detectFormat`: trimmed content starts with `[` → `cucumber`; contains `<testng-results` → `testng`; contains `<testsuite` (covers `<testsuites`) → `junit`; else `null`. `parseReport`: format = given ?? detected; null → throw `ReportParseError('unrecognized report format')`; empty/whitespace content → throw.

- [ ] **Step 1: Write failing tests:** `basic.json` (passed scenario, failed scenario with error_message "nope", scenario with undefined step, a background) → 3 results `['pass','fail','skip']`; `outline.json` (3 examples named "Login") → names `['Login #1','Login #2','Login #3']`; `detectFormat` for each fixture dir picks the right framework and returns `null` for `'<html>'`; `parseReport('')` throws `ReportParseError`; `parseReport(junitXml, 'testng')` throws.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `pnpm test packages/core` → all PASS.
- [ ] **Step 5:** Commit `feat(core): Cucumber parser and report format detection`.

---

### Task 6: Database schema

**Files:**
- Create: `packages/db/package.json` (`@flaky/db`), `src/migrate.ts`, `src/schema.ts`, `src/client.ts`, `src/index.ts`, `drizzle.config.ts`, generated `drizzle/*.sql`, `test/helpers.ts`, `test/schema.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // package.json script: "migrate": "tsx src/migrate.ts" (applies drizzle/ to FLAKY_DATABASE_URL)
  export function createDb(url: string): { db: PostgresJsDatabase<typeof schema>; close(): Promise<void> };
  // test/helpers.ts
  export async function createTestDb(): Promise<{ db; close(): Promise<void> }>; // fresh schema `test_<random>`, runs migrations, drops on close
  export async function seedRepo(db, opts?: { githubRepoId?: number; defaultBranch?: string; suspended?: boolean }): Promise<{ installationId: number; repoId: number }>;
  ```
- Tables (bigint identity PKs unless noted; `created_at timestamptz default now()` on all):
  - `installations`: `id`, `github_installation_id bigint unique`, `account_login`, `account_type`, `suspended_at timestamptz null`, `plan text default 'free'`.
  - `repos`: `id`, `installation_id → installations`, `github_repo_id bigint unique`, `full_name`, `default_branch`, `settings jsonb` default `{"autoQuarantine":true,"threshold":0.05,"minFlakyCommits":2,"commentEnabled":true,"windowDays":14,"brokenStreak":5}`.
  - `repo_tokens`: `id`, `repo_id`, `token_hash text unique`, `last_used_at`, `revoked_at`.
  - `tests`: `id`, `repo_id`, `identity_hash`, `framework`, `suite`, `name`, `file`, `status text default 'active'` (`active|broken`), `seen_on_default_branch bool default false`; unique `(repo_id, identity_hash)`.
  - `runs`: `id`, `repo_id`, `sha`, `branch`, `pr_number`, `workflow`, `job`, `matrix`, `github_run_id bigint`, `run_attempt int`, `total_tests`, `total_failures`; unique `(repo_id, github_run_id, run_attempt, job, matrix)`; index `(repo_id, sha)`.
  - `test_results`: `id`, `run_id`, `test_id`, `repo_id`, `status`, `duration_ms`, `failure_message`, `created_at`; index `(test_id, created_at)`. (Partitioning deferred to Plan 2.)
  - `test_stats`, `quarantine` (`id`, `test_id`, `repo_id`, `active bool`, `source text` `auto|manual|system`, `reason`, `created_by`, `released_at`; partial unique index on `test_id where active`), `quarantine_events` (`quarantine_id`, `action`, `actor`, `reason`), `daily_rollups` (`repo_id`, `day date`, counts; PK `(repo_id, day)`) — created now so the schema is complete; populated in Plan 2.
  - Users/access tables are added in Plan 4.

- [ ] **Step 1: Write failing test** `schema.test.ts`: `createTestDb()` then `seedRepo()` returns ids; inserting two `tests` rows with the same `(repo_id, identity_hash)` throws a unique violation; inserting two active quarantine rows for one test throws.
- [ ] **Step 2:** `pnpm db:up && pnpm test packages/db` → FAIL.
- [ ] **Step 3:** Write schema, `pnpm --filter @flaky/db exec drizzle-kit generate`, implement helpers (migrate with `drizzle-orm/postgres-js/migrator` using `migrationsSchema` + `search_path` set to the test schema).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(db): schema and migrations`.

---

### Task 7: Upload authentication

**Files:**
- Create: `apps/web` Next.js app (`pnpm create next-app` with TS, App Router, `src/`, no Tailwind yet — Plan 4 adds it), `apps/web/src/server/auth.ts`, `apps/web/vitest.config.ts`
- Test: `apps/web/test/auth.test.ts`

**Interfaces:**
- Consumes: `createTestDb`, `seedRepo` (Task 6).
- Produces:
  ```ts
  export type AuthResult = { ok: true; repoId: number; githubRepoId: number } | { ok: false; status: 401 | 403; error: string };
  export type AuthDeps = { db; audience: string; jwks: JWTVerifyGetKey }; // prod: createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'))
  export async function authenticateUpload(authorization: string | null, deps: AuthDeps): Promise<AuthResult>;
  export function generateApiToken(): { token: string; hash: string }; // token = 'ftk_' + 32 random bytes base64url
  ```
- Behavior: missing/non-Bearer → 401. `ftk_` token → sha256 lookup in `repo_tokens` where `revoked_at is null`; update `last_used_at`. Otherwise verify JWT (`jose.jwtVerify`, issuer + audience pinned); `repository_id` claim → `repos.github_repo_id` joined to non-suspended installation; unknown repo or suspended → 403 `"repository not installed"`. Invalid signature/expired → 401.

- [ ] **Step 1: Write failing tests** (generate an RS256 keypair with `jose.generateKeyPair`, use `createLocalJWKSet` as `jwks`): valid OIDC for seeded repo → `{ok:true, repoId}`; wrong audience → 401; wrong issuer → 401; expired → 401; unknown `repository_id` → 403; suspended installation → 403; valid `ftk_` token → ok and `last_used_at` set; revoked token → 401; `null` header → 401.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(web): OIDC and API-token upload authentication`.

---

### Task 8: Ingest and verdict

**Files:**
- Create: `apps/web/src/server/ingest.ts`, `apps/web/src/server/queue.ts`
- Test: `apps/web/test/ingest.test.ts`

**Interfaces:**
- Consumes: `UploadPayload`, `VerdictResponse`, `testIdentity`, `failingTests` (Task 2); db (Task 6).
- Produces:
  ```ts
  export type JobName = 'rescore' | 'pr-comment' | 'check-run';
  export interface JobQueue { send(name: JobName, data: Record<string, unknown>): Promise<void> }
  export function createPgBossQueue(url: string): JobQueue; // lazily starts pg-boss, createQueue per name
  export async function ingestUpload(db, queue: JobQueue, repoId: number, payload: UploadPayload): Promise<VerdictResponse>;
  ```
- Behavior, one transaction: insert `runs` row `on conflict do nothing`; if it already existed, skip inserts and compute the verdict from stored results (idempotency). Else upsert `tests` (`on conflict (repo_id, identity_hash) do nothing`, then select ids), insert `test_results` in chunks of 1000, set `seen_on_default_branch = true` for tests with a `pass` when `context.branch === repos.default_branch`. Verdict: `failingTests(results)` split by whether the test has an **active** `quarantine` row; `verdict = unquarantined.length ? 'fail' : 'pass'`. After commit (new runs only): send `rescore {repoId, testIds}`, `check-run {repoId, sha, workflow}`, and `pr-comment {repoId, prNumber}` when `prNumber` is not null.

- [ ] **Step 1: Write failing tests** (fake `JobQueue` recording calls):
  - 2 failing tests, 1 quarantined → `verdict 'fail'`, `quarantined.length === 1`, `unquarantined.length === 1`.
  - all failures quarantined → `'pass'`; no failures → `'pass'`, totals correct.
  - `is idempotent`: same payload twice → `test_results` count unchanged, identical verdict, queue called only once per job.
  - rerun-pass test (`[fail, pass]`) → not in either list, both rows stored.
  - pass on default branch sets `seen_on_default_branch`; pass on `feature/x` does not.
  - quarantine for a test in **another repo** with the same identity hash does not affect this repo's verdict.
  - jobs sent: `rescore`, `check-run`, and `pr-comment` only when `prNumber` set.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(web): ingest uploads and compute quarantine-aware verdict`.

---

### Task 9: Upload HTTP endpoint

**Files:**
- Create: `apps/web/src/server/upload-handler.ts`, `apps/web/src/app/api/v1/uploads/route.ts`, `apps/web/src/server/deps.ts` (singleton db/queue/jwks from env: `FLAKY_DATABASE_URL`, `PUBLIC_URL`)
- Test: `apps/web/test/upload-handler.test.ts`

**Interfaces:**
- Consumes: `authenticateUpload` (Task 7), `ingestUpload` (Task 8), `UploadPayload` (Task 2).
- Produces: `export async function handleUploadRequest(req: Request, deps: AuthDeps & { queue: JobQueue }): Promise<Response>`; `route.ts` exports `POST` calling it with `deps.ts` singletons, `runtime = 'nodejs'`.
- Behavior: requires `Content-Encoding: gzip` (else 415). Read body; > 50 MB compressed → 413. `gunzipSync(buf, { maxOutputLength: 250 * 1024 * 1024 })` failure → 413 / 400. Auth before parsing body JSON. JSON/zod failure → 400 `{error, issues}`. `payload.context.repositoryId !== auth.githubRepoId` → 403 `"repository mismatch"`. Success → 200 JSON `VerdictResponse`.

- [ ] **Step 1: Write failing tests:** valid gzip upload → 200 and body parses with `VerdictResponse`; no gzip header → 415; bad token → 401; `rejects repositoryId mismatch` → 403 and `runs` count is 0; invalid sha → 400; body over the limit (stub a 51 MB `Content-Length`/buffer) → 413.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement handler + route. **Step 4:** Run → PASS; `pnpm --filter web build` → succeeds.
- [ ] **Step 5:** Commit `feat(web): POST /api/v1/uploads endpoint`.

---

### Task 10: Action — context and outcome decision

**Files:**
- Create: `action/package.json` (`@flaky/action`), `action/tsconfig.json`, `action/src/context.ts`, `action/src/decide.ts`
- Test: `action/test/context.test.ts`, `action/test/decide.test.ts`

**Interfaces:**
- Consumes: `UploadContext`, `VerdictResponse`, `NormalizedTestResult`, `failingTests` (Task 2).
- Produces:
  ```ts
  // context.ts — `gh` is the shape of @actions/github `context`
  export function buildUploadContext(gh: GitHubContextLike, job: string, matrix: string): UploadContext;
  export function isForkPullRequest(gh: GitHubContextLike): boolean; // payload.pull_request.head.repo.fork === true || head.repo.full_name !== base.repo.full_name
  // decide.ts
  export type Decision = { fail: boolean; reason: string };
  export function decideOutcome(input: {
    filesFound: number; filesParsed: number; results: NormalizedTestResult[];
    testOutcome: string | undefined;           // steps.<id>.outcome passed by the user, optional
    verdict: VerdictResponse | null;            // null = upload skipped or failed
  }): Decision;
  ```
- `buildUploadContext`: on `pull_request`/`pull_request_target` events use `payload.pull_request.head.sha`, `head.ref`, `number`; otherwise `gh.sha`, branch from `gh.ref` minus `refs/heads/`, `prNumber: null`. `repositoryId` from `payload.repository.id`; `runId`, `runAttempt` from `gh.runId` / `process.env.GITHUB_RUN_ATTEMPT`.
- `decideOutcome` rules in order: `filesFound === 0` → fail "no test result files found"; `filesParsed === 0` → fail "no result file could be parsed"; `testOutcome === 'failure'` and `failingTests(results)` empty → fail "test step failed but no failing tests were reported"; `verdict` present → fail iff `verdict.verdict === 'fail'`; `verdict` null → fail iff `failingTests(results).length > 0` (reason mentions fallback).

- [ ] **Step 1: Write failing tests** covering each rule above (one test per rule), plus `buildUploadContext` for a `pull_request` payload (uses head sha/ref/number) and a `push` payload (`refs/heads/main` → `main`, `prNumber null`), and `isForkPullRequest` true/false.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(action): upload context and outcome decision`.

---

### Task 11: Action — run, upload, bundle

**Files:**
- Create: `action/action.yml`, `action/src/upload.ts`, `action/src/main.ts`, `action/src/index.ts`, `action/dist/index.js` (committed build output), `action/README.md` (usage + fork limitation)
- Test: `action/test/main.test.ts`, `action/test/upload.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 5, 10.
- Produces:
  ```ts
  export async function uploadResults(opts: { apiUrl: string; token: string; payload: UploadPayload; fetch?: typeof fetch }): Promise<VerdictResponse>;
  // POST `${apiUrl}/api/v1/uploads`, gzip body, Content-Encoding: gzip, 30 s timeout per attempt,
  // up to 3 attempts with 1 s / 3 s backoff on network errors and 5xx; 4xx throws immediately.
  export type ActionDeps = { core: CoreLike; gh: GitHubContextLike; globFiles(patterns: string): Promise<string[]>; readFile(p: string): Promise<string>; fetch: typeof fetch };
  export async function run(deps: ActionDeps): Promise<void>;
  ```
- `action.yml` inputs: `files` (required, newline/comma globs), `format` (default `auto`), `api-url` (required — product domain not chosen yet), `api-token` (optional), `matrix` (default `''`), `test-outcome` (optional), `job` (default `${{ github.job }}`). Outputs: `verdict`, `failures`, `quarantined`. `runs: { using: node24, main: dist/index.js }`.
- `run` flow: glob → parse each file (`parseReport`, on `ReportParseError` `core.warning` and continue) → if fork: warning "fork pull requests can't authenticate; using plain pass/fail" and verdict null → else token = `api-token` or `core.getIDToken(apiUrl)`; on token or upload error `core.warning` and verdict null → `decideOutcome` → write `core.summary` table (failures with Quarantined yes/no) → set outputs → `core.setFailed(reason)` if `fail`.

- [ ] **Step 1: Write failing tests** with fakes for all deps:
  - upload returns all-quarantined verdict while results contain a failure → `setFailed` not called, output `verdict=pass`.
  - upload returns `fail` → `setFailed` called.
  - fetch rejects 3× → warning logged, falls back, `setFailed` called because a test failed (outage test from spec).
  - fork PR → fetch never called, warning logged.
  - one unparseable file + one valid → warning, proceeds.
  - `uploadResults`: retries on 503 then succeeds (fetch called 2×); 400 → throws after 1 call; body is gzip and decodes to the payload.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; add `"build": "ncc build src/index.ts -o dist --license licenses.txt"`; run it. **Step 4:** `pnpm test action` → PASS; `node action/dist/index.js` with no env exits non-zero with a clear "Input required: files" message.
- [ ] **Step 5:** Add CI step that runs the build and fails if `git diff --exit-code action/dist` is dirty.
- [ ] **Step 6:** Commit `feat(action): parse, upload and gate CI on quarantine-aware verdict`.

---

### Task 12: Local end-to-end smoke

**Files:**
- Create: `scripts/create-dev-repo.ts` (seeds an installation + repo for a given `github_repo_id`, prints a new `ftk_` token via `generateApiToken`), `scripts/smoke.sh`, `scripts/fixtures/` (reuse a core JUnit fixture with one failure)
- Modify: root `package.json` (`"smoke": "bash scripts/smoke.sh"`), `README.md` (dev setup)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1:** `smoke.sh`: `pnpm db:up`, `pnpm --filter @flaky/db migrate`, `pnpm --filter web dev &`, wait for port 3000, run `create-dev-repo.ts` → token, then run `node action/dist/index.js` with `INPUT_FILES`, `INPUT_API-URL=http://localhost:3000`, `INPUT_API-TOKEN`, and a fake `GITHUB_EVENT_PATH` push payload + `GITHUB_SHA`, `GITHUB_REF`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT=1`. Assert exit code 1 (one unquarantined failure). Then insert an active `quarantine` row for that test via psql, re-run with `GITHUB_RUN_ATTEMPT=2`, assert exit code 0. Then stop the server and re-run with attempt 3: assert exit code 1 and output contains "fallback".
- [ ] **Step 2:** `pnpm smoke` → prints `SMOKE OK`.
- [ ] **Step 3:** `pnpm typecheck && pnpm test` → all green.
- [ ] **Step 4:** Commit `test: local end-to-end upload smoke`.
