import { isAbsolute, relative } from 'node:path';
import {
  detectFormat, failingTests, fitField, parseReport, ReportParseError, stripBom, UploadPayload,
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
  setSecret(secret: string): void;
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
  /** GITHUB_WORKSPACE; report paths inside it are recorded relative to it. */
  workspace?: string;
};

const FORMATS = new Set<string>(['junit', 'testng', 'cucumber']);
const MAX_REPORT_LENGTH = 1024;

/** The report label stored on each result: workspace-relative when the file is inside the workspace. */
function reportLabel(p: string, workspace: string | undefined): string {
  if (workspace && isAbsolute(p)) {
    const rel = relative(workspace, p);
    const outside = rel === '' || /^\.\.(?:[\\/]|$)/.test(rel) || isAbsolute(rel);
    if (!outside) return fitField(rel.replaceAll('\\', '/'), MAX_REPORT_LENGTH);
  }
  return fitField(p, MAX_REPORT_LENGTH);
}
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Error message plus the underlying cause (message/code) when present; never headers. */
function describeError(e: unknown): string {
  const base = msg(e);
  const cause = e instanceof Error ? (e.cause as { message?: unknown; code?: unknown } | undefined) : undefined;
  if (!cause || typeof cause !== 'object') return base;
  const parts = [cause.code, cause.message].filter((x): x is string => typeof x === 'string' && x !== '');
  return parts.length ? `${base} (cause: ${parts.join(': ')})` : base;
}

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
    const corruptReports: string[] = [];
    for (const p of paths) {
      const content = await deps.readFile(p);
      try {
        const report = reportLabel(p, deps.workspace);
        results.push(...parseReport(content, format).map((r) => ({ ...r, report })));
        filesParsed++;
      } catch (err) {
        if (!(err instanceof ReportParseError)) throw err;
        core.warning(`could not parse ${p}: ${err.message}`);
        // A file that looks like a report but does not parse may hide failures: fail the job.
        // Anything else (e.g. a pom.xml matched by the glob) is just skipped.
        if (detectFormat(stripBom(content)) !== null) corruptReports.push(p);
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
        const inputToken = core.getInput('api-token');
        if (inputToken) core.setSecret(inputToken);
        const token = inputToken || (await core.getIDToken(apiUrl));
        verdict = await uploadResults({
          apiUrl, token, payload: parsed.data, fetch: deps.fetch, sleep: deps.sleep,
        });
      } catch (err) {
        core.warning(`upload unavailable, falling back to plain pass/fail: ${describeError(err)}`);
        verdict = null;
      }
    }

    const decision = decideOutcome({
      filesFound: paths.length,
      filesParsed,
      corruptReports,
      results,
      testOutcome: core.getInput('test-outcome') || undefined,
      verdict,
    });
    core.setOutput('verdict', decision.fail ? 'fail' : 'pass');
    core.setOutput('failures', String(failingTests(results).length));
    core.setOutput('quarantined', String(verdict?.quarantined.length ?? 0));
    if (decision.fail) core.setFailed(decision.reason);
    try {
      await writeSummary(core, results, verdict, decision.reason);
    } catch (err) {
      core.warning(`could not write step summary: ${msg(err)}`);
    }
  } catch (err) {
    core.setFailed(`flaky-tracker action error: ${msg(err)}`);
  }
}
