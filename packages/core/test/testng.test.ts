import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTestNG, ReportParseError, failingTests } from '../src/index.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/testng/${n}`, import.meta.url), 'utf8');

describe('parseTestNG', () => {
  it('parses basic.xml', () => {
    const r = parseTestNG(fx('basic.xml'));
    expect(r.map((x) => x.status)).toEqual(['pass', 'fail', 'skip']);
    expect(r[0]!.suite).toBe('com.example.MathTest');
    expect(r[0]!.durationMs).toBe(12);
    expect(r[1]!.failureMessage).toBe('boom');
    expect(r.every((x) => x.framework === 'testng')).toBe(true);
  });

  it('treats retried SKIP as fail so the retry is a flake, not a failure', () => {
    const r = parseTestNG(fx('retried.xml'));
    expect(r.map((x) => x.status)).toEqual(['fail', 'pass']);
    expect(failingTests(r)).toEqual([]);
  });

  it('skips config methods', () => {
    expect(parseTestNG(fx('config-methods.xml'))).toHaveLength(1);
  });

  it('appends params to the name', () => {
    expect(parseTestNG(fx('parametrized.xml'))[0]!.name).toBe('adds [1, a]');
  });

  it('throws ReportParseError on non-TestNG root', () => {
    expect(() => parseTestNG('<testsuite/>')).toThrow(ReportParseError);
  });

  it('throws ReportParseError on truncated XML', () => {
    expect(() => parseTestNG('<testng-results><suite name="a">')).toThrow(ReportParseError);
  });
});

describe('parseTestNG value coercion', () => {
  it('keeps numeric-looking param values verbatim', () => {
    const xml = `<testng-results><suite name="s"><test name="t"><class name="C">
      <test-method status="PASS" name="adds" duration-ms="1">
        <params><param index="0"><value><![CDATA[007]]></value></param></params>
      </test-method></class></test></suite></testng-results>`;
    expect(parseTestNG(xml)[0]!.name).toBe('adds [007]');
  });
});

describe('parseTestNG config failures', () => {
  it('emits a failing config method as a fail result so dependent skips cannot go green', () => {
    const r = parseTestNG(fx('config-failure.xml'));
    const failing = failingTests(r);
    expect(failing).toHaveLength(1);
    expect(failing[0]).toMatchObject({
      framework: 'testng',
      suite: 'com.example.DbTest',
      name: 'connect [config]',
      status: 'fail',
      failureMessage: 'db down',
    });
    expect(r.map((x) => x.name)).toEqual(['connect [config]', 'reads', 'writes']);
  });
});
