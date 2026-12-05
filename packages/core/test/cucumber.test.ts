import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCucumber, ReportParseError } from '../src/index.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/cucumber/${n}`, import.meta.url), 'utf8');

describe('parseCucumber', () => {
  it('parses basic.json, skipping backgrounds', () => {
    const r = parseCucumber(fx('basic.json'));
    expect(r.map((x) => x.status)).toEqual(['pass', 'fail', 'skip']);
    expect(r[0]).toMatchObject({
      framework: 'cucumber',
      suite: 'Login',
      file: 'features/login.feature',
      name: 'Valid login',
      durationMs: 5,
    });
    expect(r[1]!.failureMessage).toBe('nope');
    expect(r[1]!.durationMs).toBe(5);
  });

  it('suffixes duplicate scenario names with #k', () => {
    expect(parseCucumber(fx('outline.json')).map((x) => x.name)).toEqual([
      'Login #1',
      'Login #2',
      'Login #3',
    ]);
  });

  it('counts failed hooks', () => {
    const json = JSON.stringify([
      {
        uri: 'f.feature',
        name: 'F',
        elements: [
          {
            type: 'scenario',
            name: 'S',
            before: [{ result: { status: 'failed', duration: 0, error_message: 'hook' } }],
            steps: [{ result: { status: 'passed', duration: 0 } }],
          },
        ],
      },
    ]);
    const r = parseCucumber(json);
    expect(r[0]).toMatchObject({ status: 'fail', failureMessage: 'hook' });
  });

  it('throws ReportParseError on invalid JSON or non-array', () => {
    expect(() => parseCucumber('[{')).toThrow(ReportParseError);
    expect(() => parseCucumber('{}')).toThrow(ReportParseError);
  });
});

describe('parseCucumber scenario status', () => {
  const doc = (statuses: string[]) =>
    JSON.stringify([
      {
        name: 'F',
        elements: [
          { type: 'scenario', name: 'S', steps: statuses.map((s) => ({ name: 'x', result: { status: s } })) },
        ],
      },
    ]);
  it('ambiguous -> fail', () => expect(parseCucumber(doc(['passed', 'ambiguous']))[0]!.status).toBe('fail'));
  it('unknown status -> skip, not pass', () =>
    expect(parseCucumber(doc(['passed', 'unknown']))[0]!.status).toBe('skip'));
  it('all passed -> pass', () => expect(parseCucumber(doc(['passed', 'passed']))[0]!.status).toBe('pass'));
  it('failed wins over skipped', () => expect(parseCucumber(doc(['skipped', 'failed']))[0]!.status).toBe('fail'));
});
