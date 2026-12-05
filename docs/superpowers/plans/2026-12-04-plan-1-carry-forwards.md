# Plan 1 carry-forwards (inputs for Plans 2–4)

Found while building and reviewing Plan 1 (Foundation & Ingest). Each item belongs in a later plan.

## Plan 2 (worker)
- **Upload context spoofing — must land before scoring reads `seen_on_default_branch`.** OIDC uploads are bound to `run_id`/`run_attempt`, but `sha` and `branch` are still client-supplied. Cross-check them against the OIDC `sha`/`ref`/`head_ref` claims (PR tokens carry the merge commit sha and `refs/pull/N/merge`). Otherwise a same-repo PR could claim `branch: main` and mark its new tests as seen on the default branch.
- **Lost jobs.** If `queue.send` throws after the ingest transaction commits, the idempotent retry never re-enqueues. Add an outbox or a sweep for runs without processed jobs, and make consumers idempotent.
- **Upload capacity.** Worst case is about 1 GB per request, and the synchronous gunzip/JSON.parse blocks the event loop. Add per-installation rate limiting, an upload concurrency limit, and async gunzip.
- `test_results` monthly partitioning (left to the builder by the spec).

## Plan 3 (GitHub App)
- Installation deleted/uninstalled webhooks must delete or suspend `installations` rows. Otherwise OIDC uploads keep authenticating after an uninstall.

## Plan 4 (dashboard)
- `apps/web` runs `next dev/build --webpack` with `extensionAlias` + `transpilePackages`, because Turbopack can't resolve NodeNext `.js` imports to `.ts` in workspace packages. Revisit this.
- Confirm the `cacheComponents` / `partialPrefetching` defaults in `next.config.ts`. With `cacheComponents`, routes can't export `runtime`/`dynamic`.

## Known, accepted
- A test that fails in two report files is listed twice in verdict lists and counts twice in the Action's `failures` output.
- The Action's "verdict must cover every local failure" check matches on suite+name without framework. This only affects defence in depth; the server verdict is authoritative.
- `pg` and `@opentelemetry/api` are devDependencies of `packages/db` only so that pnpm resolves a single drizzle-orm instance.
