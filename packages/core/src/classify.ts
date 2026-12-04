import { testIdentity } from './identity.js';
import type { NormalizedTestResult } from './schema.js';

/** A test is failing iff it has >=1 fail/error entry and no pass entry (a passing rerun clears it). */
export function failingTests(results: NormalizedTestResult[]): NormalizedTestResult[] {
  const byTest = new Map<string, { lastFailure?: NormalizedTestResult; passed: boolean }>();
  for (const r of results) {
    const id = testIdentity(r);
    const entry = byTest.get(id) ?? { passed: false };
    if (r.status === 'pass') entry.passed = true;
    else if (r.status === 'fail' || r.status === 'error') entry.lastFailure = r;
    byTest.set(id, entry);
  }
  const failing: NormalizedTestResult[] = [];
  for (const { lastFailure, passed } of byTest.values()) {
    if (lastFailure && !passed) failing.push(lastFailure);
  }
  return failing;
}
