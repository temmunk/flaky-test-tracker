import { describe, expect, it } from 'vitest';
import { UploadPayload } from '../src/schema.js';

const payload = (over: { sha?: string; failureMessage?: string } = {}) => ({
  version: 1,
  context: {
    repository: 'o/n', repositoryId: 1, sha: over.sha ?? 'a'.repeat(40), branch: 'main',
    prNumber: null, workflow: 'ci', job: 'test', runId: 1, runAttempt: 1,
  },
  results: [{
    framework: 'junit', suite: 'S', name: 'n', status: 'fail', durationMs: 1,
    ...(over.failureMessage !== undefined && { failureMessage: over.failureMessage }),
  }],
});

describe('UploadPayload', () => {
  it('defaults matrix to empty string', () => {
    expect(UploadPayload.parse(payload()).context.matrix).toBe('');
  });
  it('rejects 39-char sha', () => {
    expect(() => UploadPayload.parse(payload({ sha: 'a'.repeat(39) }))).toThrow();
  });
  it('rejects 4097-char failureMessage', () => {
    expect(() => UploadPayload.parse(payload({ failureMessage: 'x'.repeat(4097) }))).toThrow();
  });
});
