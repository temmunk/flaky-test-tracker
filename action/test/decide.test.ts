import type { NormalizedTestResult, VerdictResponse } from '@flaky/core';
import { describe, expect, it } from 'vitest';
import { decideOutcome } from '../src/decide.js';

const r = (name: string, status: NormalizedTestResult['status']): NormalizedTestResult => ({
  framework: 'junit', suite: 'S', name, status, durationMs: 1,
});
const verdict = (v: 'pass' | 'fail', quarantined: string[] = []): VerdictResponse => ({
  runId: '1', totals: { tests: 1, failures: 0 },
  quarantined: quarantined.map((name) => ({ testId: '1', suite: 'S', name })), unquarantined: [], verdict: v,
});
const base = {
  filesFound: 1, filesParsed: 1, corruptReports: [] as string[], results: [r('a', 'pass')], testOutcome: undefined, verdict: null,
};

describe('decideOutcome', () => {
  it('fails when no files were found', () => {
    expect(decideOutcome({ ...base, filesFound: 0, filesParsed: 0, results: [] }))
      .toEqual({ fail: true, reason: 'no test result files found' });
  });
  it('fails when no file could be parsed', () => {
    expect(decideOutcome({ ...base, filesParsed: 0, results: [] }))
      .toEqual({ fail: true, reason: 'no result file could be parsed' });
  });
  it('fails when the test step failed but no failing tests were reported', () => {
    expect(decideOutcome({ ...base, testOutcome: 'failure' }))
      .toEqual({ fail: true, reason: 'test step failed but no failing tests were reported' });
  });
  it('does not trip the outcome rule when failing tests exist', () => {
    const d = decideOutcome({ ...base, results: [r('a', 'fail')], testOutcome: 'failure', verdict: verdict('pass', ['a']) });
    expect(d.fail).toBe(false);
  });
  it('follows a fail verdict', () => {
    expect(decideOutcome({ ...base, verdict: verdict('fail') }).fail).toBe(true);
  });
  it('follows a pass verdict even when tests failed (quarantined)', () => {
    expect(decideOutcome({ ...base, results: [r('a', 'fail')], verdict: verdict('pass', ['a']) }).fail).toBe(false);
  });
  it('fails when a pass verdict does not cover a local failure', () => {
    const d = decideOutcome({ ...base, results: [r('a', 'fail'), r('b', 'fail')], verdict: verdict('pass', ['a']) });
    expect(d).toEqual({ fail: true, reason: 'server verdict does not cover local failure: S b' });
  });
  it('treats a failure in another report as uncovered by a rerun pass elsewhere', () => {
    const results = [{ ...r('a', 'fail'), report: 'one.xml' }, { ...r('a', 'pass'), report: 'two.xml' }];
    expect(decideOutcome({ ...base, results, verdict: verdict('pass') }))
      .toEqual({ fail: true, reason: 'server verdict does not cover local failure: S a' });
  });
  it('fails when a result file is corrupt, even with a pass verdict', () => {
    expect(decideOutcome({ ...base, corruptReports: ['bad.xml', 'worse.xml'], verdict: verdict('pass') }))
      .toEqual({ fail: true, reason: 'result file could not be parsed: bad.xml' });
  });
  it('still reports no files found before corrupt reports', () => {
    expect(decideOutcome({ ...base, filesFound: 0, filesParsed: 0, corruptReports: [], results: [] }).reason)
      .toBe('no test result files found');
  });
  it('without a verdict, fails on failing tests and says fallback', () => {
    const d = decideOutcome({ ...base, results: [r('a', 'fail'), r('b', 'error')] });
    expect(d.fail).toBe(true);
    expect(d.reason).toContain('fallback');
    expect(d.reason).toContain('2 failing test(s)');
  });
  it('without a verdict, passes when nothing failed', () => {
    const d = decideOutcome(base);
    expect(d.fail).toBe(false);
    expect(d.reason).toContain('fallback');
  });
  it('fails closed on a malformed verdict', () => {
    for (const bad of [undefined, 'bogus']) {
      const v = { ...verdict('pass'), verdict: bad } as unknown as VerdictResponse;
      expect(decideOutcome({ ...base, verdict: v }).fail).toBe(true);
    }
  });
});
