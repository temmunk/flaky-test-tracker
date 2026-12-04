import {
  failingTests, parseReport, ReportParseError, UploadPayload,
  type Framework, type NormalizedTestResult, type VerdictResponse,
} from '@flaky/core';
import { buildUploadContext, isForkPullRequest, type GitHubContextLike } from './context.js';
import { decideOutcome } from './decide.js';
import { uploadResults } from './upload.js';

export interface SummaryLike {
  addHeading(text: string): SummaryLike;
  addTable(rows: { data: string; header?: boolean }[][]): SummaryLike;
  write(): Promise<unknown>;
}

export interface CoreLike {
  getInput(name: string): string;
  getIDToken(audience?: string): Promise<string>;
  setOutput(name: string, value: string): void;
  setFailed(message: string): void;
  warning(message: string): void;
  info(message: string): void;
  summary: SummaryLike;
}

export type ActionDeps = {
  core: CoreLike;
  gh: GitHubContextLike;
  globFiles(patterns: string): Promise<string[]>;
  readFile(p: string): Promise<string>;
  fetch: typeof fetch;
  /** Backoff sleep, injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
};

const FORMATS = new Set<string>(['junit', 'testng', 'cucumber']);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function writeSummary(
  core: CoreLike, results: NormalizedTestResult[], verdict: VerdictResponse | null, reason: string,
) {
  const quarantined = new Set((verdict?.quarantined ?? []).map((q) => `${q.suite}\0${q.name}`));
  const failing = failingTests(results);
  core.summary.addHeading('Flaky Tracker');
  core.summary.addTable([
    [{ data: 'Test', header: true }, { data: 'Suite', header: true }, { data: 'Quarantined', header: true }],
    ...failing.map((t) => [
      { data: t.name }, { data: t.suite }, { data: quarantined.has(`${t.suite}\0${t.name}`) ? 'Yes' : 'No' },
    ]),
  ]);
  core.info(reason);
  await core.summary.write();
}

export async function run(deps: ActionDeps): Promise<void> {
  const { core, gh } = deps;
  try {
    const patterns = core.getInput('files');
    const formatInput = core.getInput('format') || 'auto';
    if (formatInput !== 'auto' && !FORMATS.has(formatInput)) {
      core.setFailed(`invalid format "${formatInput}" (expected auto, junit, testng or cucumber)`);
      return;
    }
    const format = formatInput === 'auto' ? undefined : (formatInput as Framework);
    const apiUrl = core.getInput('api-url').replace(/\/+$/, '');

    const paths = await deps.globFiles(patterns);
    const results: NormalizedTestResult[] = [];
    let filesParsed = 0;
    for (const p of paths) {
      try {
        results.push(...parseReport(await deps.readFile(p), format));
        filesParsed++;
      } catch (err) {
        if (!(err instanceof ReportParseError)) throw err;
        core.warning(`could not parse ${p}: ${err.message}`);
      }
    }

    let verdict: VerdictResponse | null = null;
    if (isForkPullRequest(gh)) {
      core.warning("fork pull requests can't authenticate; using plain pass/fail");
    } else if (filesParsed > 0) {
      try {
        const context = buildUploadContext(gh, core.getInput('job'), core.getInput('matrix'));
        const parsed = UploadPayload.safeParse({ version: 1, context, results });
        if (!parsed.success) throw new Error(`invalid upload payload: ${parsed.error.message}`);
        const token = core.getInput('api-token') || (await core.getIDToken(apiUrl));
        verdict = await uploadResults({
          apiUrl, token, payload: parsed.data, fetch: deps.fetch, sleep: deps.sleep,
        });
      } catch (err) {
        core.warning(`upload unavailable, falling back to plain pass/fail: ${msg(err)}`);
        verdict = null;
      }
    }

    const decision = decideOutcome({
      filesFound: paths.length,
      filesParsed,
      results,
      testOutcome: core.getInput('test-outcome') || undefined,
      verdict,
    });
    await writeSummary(core, results, verdict, decision.reason);
    core.setOutput('verdict', decision.fail ? 'fail' : 'pass');
    core.setOutput('failures', String(failingTests(results).length));
    core.setOutput('quarantined', String(verdict?.quarantined.length ?? 0));
    if (decision.fail) core.setFailed(decision.reason);
  } catch (err) {
    core.setFailed(`flaky-tracker action error: ${msg(err)}`);
  }
}
