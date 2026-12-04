import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { NormalizedTestResult } from '../schema.js';
import { truncateMessage } from '../identity.js';
import { ReportParseError } from '../errors.js';

type Node = Record<string, unknown>;

const ARRAY_TAGS = new Set(['suite', 'test', 'class', 'test-method', 'param']);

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

const textOf = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'object') {
    const t = (v as Node)['#text'];
    return t === undefined ? undefined : String(t);
  }
  return String(v);
};

function methodName(m: Node): string {
  const name = attr(m, 'name') ?? '';
  const params = m['params'];
  if (typeof params !== 'object' || params === null) return name;
  const values = asNodes((params as Node)['param']).map((p) => textOf(p['value']) ?? '');
  return values.length > 0 ? `${name} [${values.join(', ')}]` : name;
}

function statusOf(m: Node): NormalizedTestResult['status'] | undefined {
  switch (attr(m, 'status')) {
    case 'PASS':
      return 'pass';
    case 'FAIL':
      return 'fail';
    case 'SKIP':
      return attr(m, 'retried') === 'true' ? 'fail' : 'skip';
    default:
      return undefined;
  }
}

export function parseTestNG(xml: string): NormalizedTestResult[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new ReportParseError(`Invalid XML: ${valid.err.msg}`);

  let doc: Node;
  try {
    doc = parser.parse(xml) as Node;
  } catch (e) {
    throw new ReportParseError(`Invalid XML: ${(e as Error).message}`);
  }

  const root = doc['testng-results'];
  if (root === undefined) {
    throw new ReportParseError('Not a TestNG report: expected <testng-results> root');
  }

  const out: NormalizedTestResult[] = [];
  if (typeof root !== 'object' || root === null) return out;

  for (const suite of asNodes((root as Node)['suite']))
    for (const test of asNodes(suite['test']))
      for (const cls of asNodes(test['class'])) {
        const suiteLabel = attr(cls, 'name') ?? '';
        for (const m of asNodes(cls['test-method'])) {
          if (attr(m, 'is-config') === 'true') continue;
          const status = statusOf(m);
          if (status === undefined) continue;
          const exc = m['exception'];
          const message =
            typeof exc === 'object' && exc !== null
              ? truncateMessage(textOf((exc as Node)['message']))
              : undefined;
          out.push({
            framework: 'testng',
            suite: suiteLabel,
            name: methodName(m),
            status,
            durationMs: Math.round(parseFloat(attr(m, 'duration-ms') ?? '0')) || 0,
            ...(message !== undefined ? { failureMessage: message } : {}),
          });
        }
      }
  return out;
}
