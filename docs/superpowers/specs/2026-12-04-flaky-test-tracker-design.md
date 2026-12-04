# Flaky Test Tracker — Design

## Context
A new product (to sell, competing with BuildPulse / Trunk Flaky Tests). Teams lose time to tests that fail randomly: red CI blocks merges, people re-run jobs, and real failures get ignored. The product ingests test results from every CI run, scores each test's flakiness, keeps a quarantine list, and — the core paid value — **lets PRs merge when the only failures are quarantined flaky tests**, while telling the author exactly which failures are real.

Greenfield: `C:\Users\timmu\Desktop\Development` is empty (only `skills-lock.json`). New repo to be created at `C:\Users\timmu\Desktop\Development\flaky-tracker`.

## Decisions made with the user
- **Product, multi-tenant** (many GitHub orgs). Billing deferred, but data model ready for it.
- **GitHub App** is the integration: install on repos, sign-in with GitHub, bot PR comments + Check Runs.
- **Quarantine mutes**: if every failure in a run is quarantined, CI passes.
- **Quarantine entry: auto + manual**. Auto when score crosses a per-repo threshold; humans can add/release; every change is audited.
- **No retries by the Action**. Flaky signal comes from natural reruns (re-run attempts, matrix jobs, repeat pushes of the same SHA) and history.
- **Stack A: TypeScript everywhere** — pnpm monorepo, Next.js, Postgres + Drizzle, pg-boss worker, TS GitHub Action, shared parser/schema package.

## Goals (v1)
1. GitHub Action uploads JUnit XML, TestNG XML, Cucumber JSON after every run.
2. Store full run/result history per repo.
3. Flakiness score per test.
4. Quarantine list (auto + manual, audited), enforced via Action exit code + Check Run.
5. Sticky PR comment: "3 failures, 2 are known flaky" with per-test breakdown.
6. Dashboard: flaky tests, test detail history, quarantine, trends charts, repo settings.

## Non-goals (v1)
Billing/plans UI, GitLab/Bitbucket/other CI, Action-driven retries, other report formats, Slack/Jira integrations, self-hosted edition.

## Anti-goals (failure even if it "works")
- **Hiding a real regression.** A test that fails consistently is *broken*, not flaky — never auto-quarantine it. Auto-quarantine requires mixed pass/fail evidence (see scoring).
- **Breaking customer CI when we're down.** If the service is unreachable, the Action falls back to plain behavior: fail iff any test failed (fail-closed for correctness, never silently green), and logs a warning.
- **Leaking data across tenants.** Every query scoped by installation/repo.

## Architecture
```
flaky-tracker/                 pnpm workspace
  packages/core/               parsers (junit, testng, cucumber) -> NormalizedReport (zod schema),
                               test identity hashing, scoring functions (pure, unit-tested)
  packages/db/                 Drizzle schema + migrations, query helpers
  apps/web/                    Next.js (App Router): dashboard UI + API routes
                               (/api/v1/uploads, /api/github/webhooks, auth)
  apps/worker/                 pg-boss consumers: scoring, auto-quarantine, PR comment, check run, retention
  action/                      GitHub Action (node20, bundled with ncc), uses packages/core
  docker-compose.yml           postgres for local dev
```

### Upload flow
1. Customer workflow: test step has `continue-on-error: true`; our step runs `if: always()` with `uses: <org>/flaky-tracker-action@v1` and `files: "**/junit*.xml"` (globs; format auto-detected or `format:` input).
2. Action parses files locally into a `NormalizedReport` (shared zod schema), attaches context from env: repo, SHA, ref/branch, PR number, workflow, job name, matrix label (input), `run_id`, `run_attempt`.
3. **Auth via GitHub Actions OIDC** (`permissions: id-token: write`): server verifies the JWT against GitHub's JWKS and maps the `repository_id` claim to a repo with the App installed. No secrets to configure. Fallback: per-repo API token from dashboard (for forks / OIDC-unavailable cases).
4. `POST /api/v1/uploads` (gzip JSON, max 50 MB, idempotent on `(repo, run_id, run_attempt, job, matrix)`): server re-validates, stores run + results in one transaction, then **synchronously** classifies this run's failures against the current quarantine list and returns `{failures, quarantined[], unquarantined[], verdict}`.
5. Action prints a summary table and exits non-zero iff `unquarantined.length > 0` (or tests failed with no upload, per anti-goal).
6. Server enqueues jobs: `rescore(repo, testIds)`, `pr-comment(repo, pr)`, `check-run(repo, sha)`.

### Data model (Postgres)
- `installations` (GitHub installation id, account login/type, plan placeholder)
- `repos` (github repo id, installation, default branch, settings jsonb: `autoQuarantine`, `threshold`, `minFlakyCommits`, `commentEnabled`, `windowDays`)
- `tests` (repo, `identity_hash`, framework, suite/classname, name, file) — identity = hash(framework + suite + name); parametrized variants are distinct tests.
- `runs` (repo, sha, branch, pr_number, workflow, job, matrix, run_id, run_attempt, created_at, totals)
- `test_results` (run, test, status pass|fail|error|skip, duration_ms, failure_message truncated 4 KB) — partitioned by month.
- `test_stats` (test, window score, flaky_commits, executions, last_failure_at, updated_at) — materialized by worker.
- `quarantine` (test, active, source auto|manual, reason, created_by, created_at, released_at) + `quarantine_events` audit log.
- `daily_rollups` (repo, day, runs, failures, flaky_failures, quarantined_count, distinct_flaky_tests) — kept forever; raw results retained 90 days.
- `users`, `user_repo_access` cache (from GitHub user-to-server token, refreshed on login/TTL).

### Flakiness score
- **Context** = (sha, workflow, job, matrix). A test is *flaky on a commit* if, within one context, it has both a pass and a fail (e.g. attempt 1 failed, re-run passed). Mixed results across *different* matrix entries are not counted (could be a real platform bug).
- Secondary signal: on the default branch, fail → pass on the next commit where the test's file wasn't plausibly changed is **not** used in v1 (too noisy without diff analysis) — keep v1 to same-context evidence.
- `score = flaky_commits / commits_where_test_ran` over `windowDays` (default 14).
- **Evidence from all branches** counts toward the score, but **only tests that already exist on the default branch** (≥1 pass recorded there) are eligible for auto-quarantine. Tests new in a PR are never auto-quarantined (user decision; prevents a PR quarantining its own new race).
- **Auto-quarantine** when `score >= threshold` (default 0.05) **and** `flaky_commits >= minFlakyCommits` (default 2). Tests that only ever fail (no passes in-context) are flagged "broken" in the dashboard, never quarantined.
- **While quarantined, judge by raw failure rate** (user decision), since muted failures stop generating reruns:
  - **Broken detection:** `brokenStreak` (default 5) consecutive failures across distinct commits → status `broken`, quarantine removed (event logged, source `system`), PR comment / dashboard alert. Applies to manual and auto entries.
  - **Auto-release** (auto-sourced only): raw failure rate 0% over `windowDays` with ≥ 20 executions. Manual entries are released only manually.
- `tests.seen_on_default_branch` flag maintained at ingest.

### GitHub App
- Permissions: checks:write, pull_requests:write, actions:read, metadata:read, contents:read. Events: installation, installation_repositories, pull_request, workflow_run.
- **Check Run** "Flaky Tracker" per (head SHA, workflow): created `in_progress` on first upload, updated as uploads arrive, and **concluded only on the `workflow_run` completed webhook** (my call — prevents a required check going green before other jobs report). Success if all failures across the workflow's uploads are quarantined; failure otherwise. Customers may make it a required check. Per-job gating is still enforced immediately by the Action's exit code.
- **Sticky PR comment** (found by hidden marker, updated in place, aggregated across jobs): "3 failures, 2 are known flaky (quarantined)" + table of failures with status (flaky/quarantined, new failure, broken) and dashboard links.

### Dashboard (Next.js)
Sign in with GitHub → org picker → repo pages:
- **Overview**: KPI tiles (flaky tests, quarantined, flaky failures this week, est. CI minutes saved) + trend charts from `daily_rollups`.
- **Flaky tests** table: score, flaky commits, last seen, status; sort/filter; quarantine / release buttons.
- **Test detail**: pass/fail timeline by commit, recent failure messages grouped, quarantine audit history.
- **Quarantine**: active list + audit log.
- **Settings**: threshold, min flaky commits, window, auto-quarantine toggle, comment toggle, API token.
UI: Tailwind + shadcn/ui; charts with Recharts.

### Permissions & forks
- **Manual quarantine/release and settings changes require GitHub write (push) access** to the repo (my call — muting a test bypasses CI). Read access can view. Access cache stores the permission level.
- **Fork PRs are out of scope for v1** (user decision): no OIDC token/secrets, so the Action detects the fork, logs a clear warning, and uses plain fail-on-any-failure behavior. Documented limitation; a `workflow_run` two-step mode is a later feature.

### Security & limits
OIDC verification (issuer, audience = our URL, repo installed), request size limits, per-installation rate limit, failure messages truncated, webhook signature verification, all queries scoped through repo→installation membership checks.

## Left to the builder
Hosting provider (any container host + managed Postgres), exact UI styling, chart choices, pg partition mechanics, logging/observability library, landing/marketing page.

## Implementation milestones (to be expanded by writing-plans)
1. Monorepo scaffold, docker-compose Postgres, Drizzle schema + migrations, CI (lint, typecheck, vitest).
2. `packages/core`: three parsers with fixture tests (incl. TestNG retries, JUnit `<flakyFailure>`/`rerunFailure` Surefire elements, Cucumber scenario outlines), identity hashing, scoring.
3. Upload API + OIDC/token auth + synchronous verdict.
4. GitHub Action (bundled), with fallback behavior.
5. Worker: rescoring, auto-quarantine/release, rollups, retention.
6. GitHub App: webhooks, Check Run, sticky PR comment.
7. Dashboard: auth, pages above, quarantine actions.
8. End-to-end demo repo with a deliberately flaky test.

## Verification
- Unit: `pnpm test` — parser fixtures for all three formats, scoring edge cases (broken vs flaky, matrix isolation, thresholds).
- Integration: upload API against dockerized Postgres; verdict correct with/without quarantine.
- E2E: a demo GitHub repo with a randomly failing test, App installed against a dev deployment (or smee.io tunnel): re-run failed jobs → score rises → auto-quarantine → next PR's check passes and comment reads "1 failure, 1 known flaky". Dashboard shows the test, its timeline and trend.
- Outage test: point the Action at an unreachable URL → job fails iff tests failed, with a warning.
- Safety tests: (a) a flaky test added in a PR is never auto-quarantined; (b) a quarantined test made to fail 5× on distinct commits becomes `broken`, leaves quarantine, and the next PR's check fails; (c) Check Run stays `in_progress` until the whole workflow completes; (d) fork PR → plain behavior + warning.

## Next step after approval
Save this design to `flaky-tracker/docs/superpowers/specs/2026-12-04-flaky-test-tracker-design.md` (git init + commit), then invoke superpowers:writing-plans to turn milestones into a detailed implementation plan.
