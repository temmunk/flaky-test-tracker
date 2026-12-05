import type { Framework, NormalizedTestResult } from '../schema.js';
import { detectFormat } from '../detect.js';
import { parseCucumber } from './cucumber.js';
import { parseJUnit } from './junit.js';
import { parseTestNG } from './testng.js';

import { ReportParseError } from '../errors.js';

export { ReportParseError };

/** Removes a leading UTF-8 byte-order mark, if any. */
export function stripBom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

export function parseReport(raw: string, format?: Framework): NormalizedTestResult[] {
  const content = stripBom(raw);
  if (content.trim() === '') throw new ReportParseError('empty report');
  const fmt = format ?? detectFormat(content);
  switch (fmt) {
    case 'junit':
      return parseJUnit(content);
    case 'testng':
      return parseTestNG(content);
    case 'cucumber':
      return parseCucumber(content);
    default:
      throw new ReportParseError('unrecognized report format');
  }
}
