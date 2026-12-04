import type { Framework, NormalizedTestResult } from '../schema.js';
import { detectFormat } from '../detect.js';
import { parseCucumber } from './cucumber.js';
import { parseJUnit } from './junit.js';
import { parseTestNG } from './testng.js';

import { ReportParseError } from '../errors.js';

export { ReportParseError };

export function parseReport(raw: string, format?: Framework): NormalizedTestResult[] {
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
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
