import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { NormalizedTestResult } from '../schema.js';
import { fitField, MAX_NAME_LENGTH, MAX_SUITE_LENGTH, truncateMessage } from '../identity.js';
import { ReportParseError } from '../errors.js';

type Node = Record<string, unknown>;

const ARRAY_TAGS = new Set([
  'testsuite', 'testcase', 'flakyFailure', 'flakyError', 'rerunFailure', 'rerunError',
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  isArray: (name) => ARRAY_TAGS.has(name),
});

const attr = (n: Node, key: string): string | undefined => {
  const v = n[`@_${key}`];
  return v === undefined || v === null ? undefined : String(v);
};

const asNodes = (v: unknown): Node[] =>
  Array.isArray(v) ? v.filter((x): x is Node => typeof x === 'object' && x !== null) : [];

function messageOf(el: unknown): string | undefined {
  if (typeof el === 'string') return truncateMessage(el || undefined);
  if (typeof el !== 'object' || el === null) return undefined;
  const n = el as Node;
  const text = n['#text'];
  return truncateMessage(attr(n, 'message') ?? (text === undefined ? undefined : String(text)));
}

function walkSuite(suite: Node, out: NormalizedTestResult[]): void {
  const suiteName = attr(suite, 'name') ?? '';
  const suiteFile = attr(suite, 'file');

  for (const tc of asNodes(suite['testcase'])) {
    const name = fitField(attr(tc, 'name') ?? '', MAX_NAME_LENGTH);
    const suiteLabel = fitField(attr(tc, 'classname') || suiteName, MAX_SUITE_LENGTH);
    const file = attr(tc, 'file') ?? suiteFile;
    const durationMs = Math.round(parseFloat(attr(tc, 'time') ?? '0') * 1000) || 0;
    const entry = (
      status: NormalizedTestResult['status'],
      failureMessage?: string,
    ): NormalizedTestResult => ({
      framework: 'junit',
      suite: suiteLabel,
      name,
      ...(file !== undefined ? { file } : {}),
      status,
      durationMs,
      ...(failureMessage !== undefined ? { failureMessage } : {}),
    });

    for (const key of ['flakyFailure', 'rerunFailure'])
      for (const f of asNodes(tc[key])) out.push(entry('fail', messageOf(f)));
    for (const key of ['flakyError', 'rerunError'])
      for (const f of asNodes(tc[key])) out.push(entry('error', messageOf(f)));

    if (tc['failure'] !== undefined) out.push(entry('fail', messageOf(tc['failure'])));
    else if (tc['error'] !== undefined) out.push(entry('error', messageOf(tc['error'])));
    else if (tc['skipped'] !== undefined) out.push(entry('skip', messageOf(tc['skipped'])));
    else out.push(entry('pass'));
  }

  for (const child of asNodes(suite['testsuite'])) walkSuite(child, out);
}

export function parseJUnit(xml: string): NormalizedTestResult[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new ReportParseError(`Invalid XML: ${valid.err.msg}`);

  let doc: Node;
  try {
    doc = parser.parse(xml) as Node;
  } catch (e) {
    throw new ReportParseError(`Invalid XML: ${(e as Error).message}`);
  }

  const out: NormalizedTestResult[] = [];
  if (doc['testsuite'] !== undefined) {
    for (const s of asNodes(doc['testsuite'])) walkSuite(s, out);
  } else if (typeof doc['testsuites'] === 'object' && doc['testsuites'] !== null) {
    for (const s of asNodes((doc['testsuites'] as Node)['testsuite'])) walkSuite(s, out);
  } else if (doc['testsuites'] === undefined) {
    throw new ReportParseError('Not a JUnit report: expected <testsuites> or <testsuite> root');
  }
  return out;
}
