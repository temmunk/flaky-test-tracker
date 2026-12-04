import { failingTests, type NormalizedTestResult, type VerdictResponse } from '@flaky/core';

export type Decision = { fail: boolean; reason: string };

export function decideOutcome(input: {
  filesFound: number;
  filesParsed: number;
  results: NormalizedTestResult[];
  /** `steps.<id>.outcome` passed by the user, optional. */
  testOutcome: string | undefined;
  /** null = upload skipped or failed. */
  verdict: VerdictResponse | null;
}): Decision {
  if (input.filesFound === 0) return { fail: true, reason: 'no test result files found' };
  if (input.filesParsed === 0) return { fail: true, reason: 'no result file could be parsed' };

  const failing = failingTests(input.results);
  if (input.testOutcome === 'failure' && failing.length === 0) {
    return { fail: true, reason: 'test step failed but no failing tests were reported' };
  }

  if (input.verdict) {
    // Fail closed: anything other than an explicit 'pass' fails.
    const fail = input.verdict.verdict !== 'pass';
    return { fail, reason: `flaky-tracker verdict: ${input.verdict.verdict}` };
  }

  return {
    fail: failing.length > 0,
    reason: `upload unavailable (fallback): ${failing.length} failing test(s)`,
  };
}
