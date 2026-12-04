import { testIdentity } from './identity.js';
import type { NormalizedTestResult } from './schema.js';

/**
 * A test is failing iff it has >=1 fail/error entry and no pass entry within the same report file
 * (a passing rerun in that report clears it; a pass in another report does not).
 * Returns one entry (the last failure) per (test identity, report) group.
 */
export function failingTests(results: NormalizedTestResult[]): NormalizedTestResult[] {
  const byGroup = new Map<string, { lastFailure?: NormalizedTestResult; passed: boolean }>();
  for (const r of results) {
    const key = `${testIdentity(r)}\0${r.report ?? ''}`;
    const entry = byGroup.get(key) ?? { passed: false };
    if (r.status === 'pass') entry.passed = true;
    else if (r.status === 'fail' || r.status === 'error') entry.lastFailure = r;
    byGroup.set(key, entry);
  }
  const failing: NormalizedTestResult[] = [];
  for (const { lastFailure, passed } of byGroup.values()) {
    if (lastFailure && !passed) failing.push(lastFailure);
  }
  return failing;
}
