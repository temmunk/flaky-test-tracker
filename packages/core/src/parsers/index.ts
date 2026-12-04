import type { Framework, NormalizedTestResult } from '../schema.js';
import { detectFormat } from '../detect.js';
import { parseCucumber } from './cucumber.js';
import { parseJUnit } from './junit.js';
import { parseTestNG } from './testng.js';

export class ReportParseError extends Error {
  override name = 'ReportParseError';
}

export function parseReport(content: string, format?: Framework): NormalizedTestResult[] {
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
