import type { NormalizedTestResult } from '../schema.js';
import { fitField, MAX_NAME_LENGTH, MAX_SUITE_LENGTH, truncateMessage } from '../identity.js';
import { ReportParseError } from '../errors.js';

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.filter(isNode) : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function parseCucumber(json: string): NormalizedTestResult[] {
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch (e) {
    throw new ReportParseError(`Invalid JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(doc)) {
    throw new ReportParseError('Not a Cucumber report: expected a JSON array of features');
  }

  const out: NormalizedTestResult[] = [];
  for (const feature of nodes(doc)) {
    const suite = fitField(str(feature['name']) ?? '', MAX_SUITE_LENGTH);
    const file = str(feature['uri']);
    const scenarios = nodes(feature['elements']).filter((e) => e['type'] === 'scenario');

    const totals = new Map<string, number>();
    for (const s of scenarios) {
      const n = str(s['name']) ?? '';
      totals.set(n, (totals.get(n) ?? 0) + 1);
    }
    const seen = new Map<string, number>();

    for (const s of scenarios) {
      const base = str(s['name']) ?? '';
      const k = (seen.get(base) ?? 0) + 1;
      seen.set(base, k);
      const name = fitField((totals.get(base) ?? 0) > 1 ? `${base} #${k}` : base, MAX_NAME_LENGTH);

      const results = [...nodes(s['before']), ...nodes(s['steps']), ...nodes(s['after'])]
        .map((x) => x['result'])
        .filter(isNode);
      const statuses = results.map((r) => r['status']);
      // Fail closed: only an all-'passed' scenario passes; unknown statuses are skips, never passes.
      const status = statuses.some((x) => x === 'failed' || x === 'ambiguous')
        ? 'fail'
        : statuses.every((x) => x === 'passed')
          ? 'pass'
          : 'skip';
      const nanos = results.reduce(
        (sum, r) => sum + (typeof r['duration'] === 'number' ? r['duration'] : 0),
        0,
      );
      const failed = results.find((r) => r['status'] === 'failed' || r['status'] === 'ambiguous');
      const message = truncateMessage(str(failed?.['error_message']));

      out.push({
        framework: 'cucumber',
        suite,
        name,
        ...(file !== undefined ? { file } : {}),
        status,
        durationMs: Math.round(nanos / 1e6),
        ...(message !== undefined ? { failureMessage: message } : {}),
      });
    }
  }
  return out;
}
