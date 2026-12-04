import { UploadPayload, VerdictResponse } from '@flaky/core';
import { gzipSync } from 'node:zlib';

const ATTEMPT_TIMEOUT_MS = 30_000;
const BACKOFF_MS = [1000, 3000];
const MAX_ATTEMPTS = 3;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * POST the payload (gzip JSON). Network errors, timeouts and 5xx are retried (3 attempts total,
 * 1 s then 3 s backoff); 4xx and an invalid 200 body throw immediately.
 */
export async function uploadResults(opts: {
  apiUrl: string;
  token: string;
  payload: UploadPayload;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): Promise<VerdictResponse> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const url = `${opts.apiUrl.replace(/\/+$/, '')}/api/v1/uploads`;
  const body = gzipSync(JSON.stringify(opts.payload));

  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(BACKOFF_MS[attempt - 1]!);
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          Authorization: `Bearer ${opts.token}`,
        },
        body,
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      if (res.status >= 500) throw new HttpError(res.status, `upload failed with status ${res.status}`);
      if (res.status >= 400) throw new HttpError(res.status, `upload rejected with status ${res.status}`);
      const parsed = VerdictResponse.safeParse(await res.json().catch(() => undefined));
      if (!parsed.success) throw new HttpError(0, 'upload returned an invalid verdict response');
      return parsed.data;
    } catch (err) {
      if (err instanceof HttpError && !(err.status >= 500)) throw err;
      lastError = err;
    }
  }
  throw lastError;
}
