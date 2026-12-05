import type { UploadPayload } from '@flaky/core';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { uploadResults } from '../src/upload.js';

const payload: UploadPayload = {
  version: 1,
  context: {
    repository: 'o/r', repositoryId: 1, sha: 'a'.repeat(40), branch: 'main', prNumber: null,
    workflow: 'CI', job: 'test', matrix: '', runId: 1, runAttempt: 1,
  },
  results: [{ framework: 'junit', suite: 'S', name: 'a', status: 'fail', durationMs: 1 }],
};
const verdictBody = {
  runId: '1', totals: { tests: 1, failures: 1 }, quarantined: [], unquarantined: [], verdict: 'fail',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noSleep = vi.fn(async (_ms: number) => {});
const base = { apiUrl: 'https://x.test', token: 'tok', payload, sleep: noSleep };

describe('uploadResults', () => {
  it('retries on 503 then succeeds, with 1s backoff', async () => {
    noSleep.mockClear();
    const fetch = vi.fn().mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(200, verdictBody));
    const v = await uploadResults({ ...base, fetch });
    expect(v.verdict).toBe('fail');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(noSleep).toHaveBeenCalledWith(1000);
  });

  it('gives up after 3 attempts with 1s then 3s backoff', async () => {
    noSleep.mockClear();
    const fetch = vi.fn().mockRejectedValue(new Error('net down'));
    await expect(uploadResults({ ...base, fetch })).rejects.toThrow('net down');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(noSleep.mock.calls.map((c) => c[0])).toEqual([1000, 3000]);
  });

  it('throws immediately on 400', async () => {
    const fetch = vi.fn().mockResolvedValue(json(400, { error: 'bad' }));
    await expect(uploadResults({ ...base, fetch })).rejects.toThrow(/400/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('throws on a 200 body that is not a valid verdict', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, { verdict: 'maybe' }));
    await expect(uploadResults({ ...base, fetch })).rejects.toThrow(/invalid/i);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends a gzip body to the uploads endpoint with auth', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, verdictBody));
    await uploadResults({ ...base, apiUrl: 'https://x.test', fetch });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://x.test/api/v1/uploads');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Encoding']).toBe('gzip');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(gunzipSync(init.body).toString('utf8'))).toEqual(payload);
  });
});
