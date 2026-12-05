import type { VerdictResponse } from '@flaky/core';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { GitHubContextLike } from '../src/context.js';
import { run, type ActionDeps } from '../src/main.js';

const JUNIT_FAIL = `<testsuite name="S"><testcase classname="S" name="a"><failure message="boom"/></testcase></testsuite>`;
const JUNIT_OK = `<testsuite name="S"><testcase classname="S" name="b"/></testsuite>`;

const gh = (over: Partial<GitHubContextLike> = {}): GitHubContextLike => ({
  eventName: 'push', sha: 'a'.repeat(40), ref: 'refs/heads/main', workflow: 'CI', runId: 7,
  payload: { repository: { id: 1, full_name: 'o/r' } },
  ...over,
});
const verdict = (v: 'pass' | 'fail', quarantined = false): VerdictResponse => ({
  runId: '1', totals: { tests: 1, failures: 1 },
  quarantined: quarantined ? [{ testId: 't', suite: 'S', name: 'a' }] : [],
  unquarantined: quarantined ? [] : [{ testId: 't', suite: 'S', name: 'a' }],
  verdict: v,
});
const resp = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function setup(opts: {
  files?: Record<string, string>;
  inputs?: Record<string, string>;
  fetch?: typeof fetch;
  gh?: GitHubContextLike;
  idToken?: () => Promise<string>;
} = {}) {
  const files = opts.files ?? { 'r.xml': JUNIT_FAIL };
  const inputs: Record<string, string> = {
    files: '**/*.xml', format: 'auto', 'api-url': 'https://x.test/', 'api-token': 'ftk_secret', matrix: '', job: 'test',
    ...opts.inputs,
  };
  const outputs: Record<string, string> = {};
  const summary = { addHeading: vi.fn(() => summary), addTable: vi.fn(() => summary), write: vi.fn(async () => summary) };
  const core = {
    getInput: vi.fn((n: string) => inputs[n] ?? ''),
    getIDToken: vi.fn(opts.idToken ?? (async () => 'oidc-token')),
    setOutput: vi.fn((k: string, v: string) => { outputs[k] = v; }),
    setFailed: vi.fn(),
    warning: vi.fn(),
    setSecret: vi.fn(),
    info: vi.fn(),
    summary,
  };
  const fetchFn = opts.fetch ?? (vi.fn(async () => resp(200, verdict('pass', true))) as unknown as typeof fetch);
  const deps: ActionDeps = {
    core,
    gh: opts.gh ?? gh(),
    globFiles: async () => Object.keys(files),
    readFile: async (p) => files[p]!,
    fetch: fetchFn,
    sleep: async () => {},
  };
  return { deps, core, outputs, fetchFn, summary };
}

describe('run', () => {
  it('passes when upload says all failures are quarantined', async () => {
    const { deps, core, outputs, fetchFn } = setup();
    await run(deps);
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(outputs.verdict).toBe('pass');
    expect(outputs.quarantined).toBe('1');
    expect(outputs.failures).toBe('1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect((fetchFn as any).mock.calls[0][0]).toBe('https://x.test/api/v1/uploads');
  });

  it('fails when the verdict is fail', async () => {
    const { deps, core, outputs } = setup({
      fetch: vi.fn(async () => resp(200, verdict('fail'))) as unknown as typeof fetch,
    });
    await run(deps);
    expect(core.setFailed).toHaveBeenCalledTimes(1);
    expect(outputs.verdict).toBe('fail');
  });

  it('falls back to plain pass/fail when the upload keeps failing', async () => {
    const f = vi.fn(async () => { throw new Error('net'); });
    const { deps, core, outputs } = setup({ fetch: f as unknown as typeof fetch });
    await run(deps);
    expect(f).toHaveBeenCalledTimes(3);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('fallback'));
    expect(outputs.verdict).toBe('fail');
  });

  it('falls back and passes when upload fails but no test failed', async () => {
    const f = vi.fn(async () => { throw new Error('net'); });
    const { deps, core } = setup({ files: { 'r.xml': JUNIT_OK }, fetch: f as unknown as typeof fetch });
    await run(deps);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('falls back when the 200 body is invalid', async () => {
    const { deps, core } = setup({ fetch: vi.fn(async () => resp(200, { nope: 1 })) as unknown as typeof fetch });
    await run(deps);
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('fallback'));
  });

  it('falls back when token acquisition throws', async () => {
    const { deps, core, fetchFn } = setup({
      inputs: { 'api-token': '' },
      idToken: async () => { throw new Error('no oidc'); },
    });
    await run(deps);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('no oidc'));
    expect(core.setFailed).toHaveBeenCalled();
  });

  it('uses OIDC with the trimmed api url as audience when no api-token', async () => {
    const { deps, core } = setup({ inputs: { 'api-token': '' } });
    await run(deps);
    expect(core.getIDToken).toHaveBeenCalledWith('https://x.test');
  });

  it('falls back when the context cannot be built', async () => {
    const { deps, core, fetchFn } = setup({ gh: gh({ payload: {} }) });
    await run(deps);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalled();
    expect(core.setFailed).toHaveBeenCalled();
  });

  it('skips upload on fork PRs with a warning', async () => {
    const pr = {
      number: 3,
      head: { sha: 'b'.repeat(40), ref: 'x', repo: { fork: true, full_name: 'f/r' } },
      base: { repo: { full_name: 'o/r' } },
    };
    const { deps, core, fetchFn } = setup({
      gh: gh({ eventName: 'pull_request', payload: { repository: { id: 1, full_name: 'o/r' }, pull_request: pr } }),
    });
    await run(deps);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalledWith("fork pull requests can't authenticate; using plain pass/fail");
    expect(core.setFailed).toHaveBeenCalled();
  });

  it('warns about an unparseable file and proceeds with the valid one', async () => {
    const { deps, core, fetchFn } = setup({ files: { 'bad.xml': 'not a report', 'ok.xml': JUNIT_FAIL } });
    await run(deps);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('bad.xml'));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('fails the job on a truncated report even when the other failures are quarantined, and still uploads', async () => {
    const { deps, core, fetchFn, outputs } = setup({
      files: { 'truncated.xml': '<testsuite name="S"><testcase classname="S" name="x">', 'ok.xml': JUNIT_FAIL },
    });
    await run(deps);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(core.setFailed).toHaveBeenCalledWith('result file could not be parsed: truncated.xml');
    expect(outputs.verdict).toBe('fail');
  });

  it('skips a non-report XML file with a warning and passes', async () => {
    const { deps, core } = setup({
      files: { 'pom.xml': '<project><modelVersion>4.0.0</modelVersion></project>', 'ok.xml': JUNIT_OK },
      fetch: vi.fn(async () => resp(200, { ...verdict('pass'), unquarantined: [] })) as unknown as typeof fetch,
    });
    await run(deps);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('pom.xml'));
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('tags each result with its report path relative to the workspace', async () => {
    const { deps, fetchFn } = setup({ files: { '/ws/a/r.xml': JUNIT_FAIL, '/elsewhere/s.xml': JUNIT_OK } });
    deps.workspace = '/ws';
    await run(deps);
    const body = (fetchFn as any).mock.calls[0][1].body as Buffer;
    const sent = JSON.parse(gunzipSync(body).toString('utf8'));
    expect(sent.results.map((x: { report?: string }) => x.report)).toEqual(['a/r.xml', '/elsewhere/s.xml']);
  });

  it('fails when the server says pass but a local failure is not quarantined', async () => {
    const { deps, core } = setup({
      fetch: vi.fn(async () => resp(200, { ...verdict('pass'), unquarantined: [] })) as unknown as typeof fetch,
    });
    await run(deps);
    expect(core.setFailed).toHaveBeenCalledWith('server verdict does not cover local failure: S a');
  });

  it('honours an explicit format instead of auto-detecting', async () => {
    const { deps, core } = setup({ inputs: { format: 'cucumber' } });
    await run(deps);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('r.xml'));
  });

  it('fails when no files match', async () => {
    const { deps, core } = setup({ files: {} });
    await run(deps);
    expect(core.setFailed).toHaveBeenCalledWith('no test result files found');
  });

  it('never logs the token', async () => {
    const { deps, core } = setup({ fetch: vi.fn(async () => { throw new Error('net'); }) as unknown as typeof fetch });
    await run(deps);
    const logged = JSON.stringify([...core.warning.mock.calls, ...core.info.mock.calls, ...core.setFailed.mock.calls]);
    expect(logged).not.toContain('ftk_secret');
  });

  it('writes a summary table of failures with quarantine status', async () => {
    const { deps, summary } = setup();
    await run(deps);
    expect(summary.addTable).toHaveBeenCalled();
    expect(JSON.stringify(summary.addTable.mock.calls)).toContain('Yes');
    expect(summary.write).toHaveBeenCalled();
  });

  it('setFailed on unexpected exceptions elsewhere', async () => {
    const { deps, core } = setup();
    deps.globFiles = async () => { throw new Error('glob exploded'); };
    await run(deps);
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('glob exploded'));
  });

  it('still applies the decision and outputs when the summary write throws', async () => {
    const { deps, core, outputs, summary } = setup();
    summary.write.mockRejectedValue(new Error('summary boom'));
    await run(deps);
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(outputs.verdict).toBe('pass');
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('summary boom'));
  });

  it('masks the api-token input', async () => {
    const { deps, core } = setup();
    await run(deps);
    expect(core.setSecret).toHaveBeenCalledWith('ftk_secret');
  });

  it('includes the network error cause in the fallback warning', async () => {
    const err = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
    const f = vi.fn(async () => { throw err; });
    const { deps, core } = setup({ fetch: f as unknown as typeof fetch });
    await run(deps);
    const w = core.warning.mock.calls.map((c) => c[0]).join(' | ');
    expect(w).toContain('ENOTFOUND');
    expect(w).toContain('getaddrinfo');
  });
});
