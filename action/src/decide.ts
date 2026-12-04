import { failingTests, type NormalizedTestResult, type VerdictResponse } from '@flaky/core';

export type Decision = { fail: boolean; reason: string };

export function decideOutcome(input: {
  filesFound: number;
  filesParsed: number;
  /** Files that look like a report (format detected) but could not be parsed. */
  corruptReports: string[];
  results: NormalizedTestResult[];
  /** `steps.<id>.outcome` passed by the user, optional. */
  testOutcome: string | undefined;
  /** null = upload skipped or failed. */
  verdict: VerdictResponse | null;
}): Decision {
  if (input.filesFound === 0) return { fail: true, reason: 'no test result files found' };
  if (input.corruptReports.length > 0) {
    return { fail: true, reason: `result file could not be parsed: ${input.corruptReports[0]}` };
  }
  if (input.filesParsed === 0) return { fail: true, reason: 'no result file could be parsed' };

  const failing = failingTests(input.results);
  if (input.testOutcome === 'failure' && failing.length === 0) {
    return { fail: true, reason: 'test step failed but no failing tests were reported' };
  }

  if (input.verdict) {
    // Fail closed: anything other than an explicit 'pass' fails.
    if (input.verdict.verdict !== 'pass') {
      return { fail: true, reason: `flaky-tracker verdict: ${input.verdict.verdict}` };
    }
    // Defence in depth: a pass must cover every failure seen locally by quarantining it.
    const quarantined = new Set(input.verdict.quarantined.map((q) => `${q.suite}\0${q.name}`));
    const uncovered = failing.find((t) => !quarantined.has(`${t.suite}\0${t.name}`));
    if (uncovered) {
      return { fail: true, reason: `server verdict does not cover local failure: ${uncovered.suite} ${uncovered.name}` };
    }
    return { fail: false, reason: 'flaky-tracker verdict: pass' };
  }

  return {
    fail: failing.length > 0,
    reason: `upload unavailable (fallback): ${failing.length} failing test(s)`,
  };
}
