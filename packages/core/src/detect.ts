import type { Framework } from './schema.js';

export function detectFormat(content: string): Framework | null {
  if (content.trimStart().startsWith('[')) return 'cucumber';
  if (content.includes('<testng-results')) return 'testng';
  if (content.includes('<testsuite')) return 'junit';
  return null;
}
