import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseJUnit, ReportParseError, failingTests } from '../src/index.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/junit/${n}`, import.meta.url), 'utf8');

describe('parseJUnit', () => {
  it('parses basic.xml', () => {
    const r = parseJUnit(fx('basic.xml'));
    expect(r.map((x) => x.status)).toEqual(['pass', 'fail', 'skip']);
    expect(r[0]!.durationMs).toBe(1500);
    expect(r[0]!.suite).toBe('math.Add');
    expect(r[0]!.file).toBe('math.test.js');
    expect(r[1]!.failureMessage).toBe('expected 1 got 2');
    expect(r.every((x) => x.framework === 'junit')).toBe(true);
  });

  it('uses the nearest enclosing suite name for nested suites', () => {
    const r = parseJUnit(fx('nested-suites.xml'));
    expect(r).toHaveLength(1);
    expect(r[0]!.suite).toBe('inner');
  });

  it('emits flakyFailure entries before the passing entry', () => {
    const r = parseJUnit(fx('surefire-flaky.xml'));
    expect(r.map((x) => x.status)).toEqual(['fail', 'fail', 'pass']);
    expect(r[0]!.failureMessage).toBe('boom 1');
    expect(failingTests(r)).toEqual([]);
  });

  it('emits rerunFailure entries alongside the failure', () => {
    const r = parseJUnit(fx('surefire-rerun-fail.xml'));
    expect(r.map((x) => x.status)).toEqual(['fail', 'fail', 'fail']);
    expect(failingTests(r)).toHaveLength(1);
  });

  it('parses a single testsuite root', () => {
    const r = parseJUnit(fx('single-testsuite-root.xml'));
    expect(r).toHaveLength(1);
    expect(r[0]!.suite).toBe('Solo');
    expect(r[0]!.durationMs).toBe(3);
  });

  it('maps error elements and falls back to element text', () => {
    const r = parseJUnit('<testsuite name="S"><testcase name="t"><error>kaboom</error></testcase></testsuite>');
    expect(r[0]).toMatchObject({ status: 'error', failureMessage: 'kaboom' });
  });

  it('truncates long messages', () => {
    const r = parseJUnit(`<testsuite name="S"><testcase name="t"><failure message="${'x'.repeat(5000)}"/></testcase></testsuite>`);
    expect(r[0]!.failureMessage).toHaveLength(4096);
  });

  it('throws ReportParseError on non-JUnit root and truncated XML', () => {
    expect(() => parseJUnit('<html/>')).toThrow(ReportParseError);
    expect(() => parseJUnit('<testsuite')).toThrow(ReportParseError);
  });
});
