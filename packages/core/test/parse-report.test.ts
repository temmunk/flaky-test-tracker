import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectFormat, parseReport, ReportParseError, type Framework } from '../src/index.js';

const dirs: Framework[] = ['junit', 'testng', 'cucumber'];

describe('detectFormat', () => {
  for (const d of dirs) {
    it(`detects every ${d} fixture`, () => {
      const base = new URL(`./fixtures/${d}/`, import.meta.url);
      for (const f of readdirSync(base)) {
        expect(detectFormat(readFileSync(new URL(f, base), 'utf8')), f).toBe(d);
      }
    });
  }
  it('returns null for unknown content', () => {
    expect(detectFormat('<html>')).toBeNull();
  });
});

describe('parseReport', () => {
  it('auto-detects the format', () => {
    const c = readFileSync(new URL('./fixtures/cucumber/basic.json', import.meta.url), 'utf8');
    expect(parseReport(c)).toHaveLength(3);
  });
  it('throws on empty or whitespace content', () => {
    expect(() => parseReport('')).toThrow(ReportParseError);
    expect(() => parseReport('  \n')).toThrow(ReportParseError);
  });
  it('throws on unrecognized content', () => {
    expect(() => parseReport('<html>')).toThrow('unrecognized report format');
  });
  it('throws when the explicit format does not match', () => {
    const x = readFileSync(new URL('./fixtures/junit/basic.xml', import.meta.url), 'utf8');
    expect(() => parseReport(x, 'testng')).toThrow(ReportParseError);
  });
  it('strips a leading UTF-8 BOM', () => {
    const j = readFileSync(new URL('./fixtures/junit/basic.xml', import.meta.url), 'utf8');
    const c = readFileSync(new URL('./fixtures/cucumber/basic.json', import.meta.url), 'utf8');
    expect(parseReport('﻿' + j).length).toBeGreaterThan(0);
    expect(parseReport('﻿' + c)).toHaveLength(3);
  });
});
