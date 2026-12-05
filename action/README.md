# Flaky Tracker Action

Parses JUnit XML, TestNG XML or Cucumber JSON results, uploads them to Flaky Tracker, and fails the
job only for failures that are not quarantined.

```yaml
permissions:
  id-token: write   # needed for OIDC authentication
  contents: read

steps:
  - id: tests
    run: mvn test
    continue-on-error: true
  - uses: OWNER/flaky-tracker/action@v1
    if: always()
    with:
      files: "**/target/surefire-reports/*.xml"
      api-url: https://your-flaky-tracker.example
      test-outcome: ${{ steps.tests.outcome }}
```

Authentication uses a GitHub OIDC token by default (`id-token: write`), or an `api-token` (`ftk_...`).

## Matrix jobs

Each upload is keyed by run, attempt, job and `matrix`. Matrix jobs share a job name, so they **must**
set a unique `matrix` input, for example:

```yaml
    with:
      matrix: ${{ toJSON(matrix) }}   # or any label unique per matrix cell
```

Without it, the second matrix cell's upload collides with the first: the server rejects it (409 upload
key conflict), and that job falls back to plain pass/fail (any failing test fails it; quarantine is not
applied).

## Failure behaviour

The action fails closed. If the upload is impossible (outage, auth error, invalid response) it warns
and falls back to plain pass/fail: the job fails if any test failed. It also fails if no result files
are found or none can be parsed, if any file that looks like a report (JUnit/TestNG/Cucumber) cannot be
parsed (files the glob matches that are not reports, e.g. `pom.xml`, are skipped with a warning), and
if the server says "pass" but a locally failing test is not in its quarantined list.

## Fork pull requests

Fork PRs cannot obtain OIDC tokens or secrets. For them the action skips the upload, warns, and uses
plain pass/fail: any failing test fails the job, quarantine is not applied.

## Development

`dist/index.js` is committed build output (esbuild, CommonJS). Rebuild with `pnpm --filter @flaky/action build`
and commit the result; CI fails if it is out of date.
