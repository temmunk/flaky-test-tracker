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

## Failure behaviour

The action fails closed. If the upload is impossible (outage, auth error, invalid response) it warns
and falls back to plain pass/fail: the job fails if any test failed. It also fails if no result files
are found or none can be parsed.

## Fork pull requests

Fork PRs cannot obtain OIDC tokens or secrets. For them the action skips the upload, warns, and uses
plain pass/fail: any failing test fails the job, quarantine is not applied.

## Development

`dist/index.js` is committed build output (esbuild, CommonJS). Rebuild with `pnpm --filter @flaky/action build`
and commit the result; CI fails if it is out of date.
