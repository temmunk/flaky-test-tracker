# flaky-tracker

Detects and quarantines flaky tests from CI test reports (JUnit XML, TestNG XML, Cucumber JSON).

## Dev setup

Prerequisites: Node 24, pnpm, Docker.

```sh
pnpm install
pnpm db:up                         # Postgres 17 via docker compose
pnpm --filter @flaky/db migrate    # apply migrations
pnpm test
pnpm smoke                         # local end-to-end upload smoke; prints SMOKE OK
```

`pnpm smoke` starts the web dev server on port 3000, seeds a repo and API token, runs the built
Action (`action/dist/index.js`) against it, and checks the quarantine-aware exit codes and the
server-down fallback. It stops the server when it finishes.

## Matrix jobs

Uploads are idempotent on `(repo, run, attempt, job, matrix)`. Matrix jobs must set the Action's `matrix`
input to something unique per cell, e.g. `matrix: ${{ toJSON(matrix) }}`. Without it, a second cell's
upload with different results is rejected (HTTP 409), and that job falls back to plain pass/fail.
See [action/README.md](action/README.md).

## Environment variables

- `FLAKY_DATABASE_URL`: Postgres connection string. Default `postgres://flaky:flaky@localhost:5432/flaky`.
- `PUBLIC_URL`: public base URL of the web app (e.g. `http://localhost:3000`); also the OIDC audience.

This repo intentionally ignores `DATABASE_URL` (it is often set globally for other projects). Only
`FLAKY_DATABASE_URL` is read.
