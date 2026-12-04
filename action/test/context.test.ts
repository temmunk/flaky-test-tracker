import { describe, expect, it } from 'vitest';
import { buildUploadContext, isForkPullRequest, type GitHubContextLike } from '../src/context.js';

const SHA = 'a'.repeat(40);
const HEAD_SHA = 'b'.repeat(40);

const pr = (headRepo: { fork?: boolean; full_name: string } | undefined): GitHubContextLike => ({
  eventName: 'pull_request',
  sha: SHA,
  ref: 'refs/pull/7/merge',
  workflow: 'CI',
  runId: 99,
  payload: {
    pull_request: {
      number: 7,
      head: { sha: HEAD_SHA, ref: 'feature/x', repo: headRepo },
      base: { repo: { full_name: 'o/r' } },
    },
    repository: { id: 123, full_name: 'o/r' },
  },
});

const push: GitHubContextLike = {
  eventName: 'push',
  sha: SHA,
  ref: 'refs/heads/main',
  workflow: 'CI',
  runId: 99,
  payload: { repository: { id: 123, full_name: 'o/r' } },
};

describe('buildUploadContext', () => {
  it('uses head sha/ref/number for pull_request events', () => {
    expect(buildUploadContext(pr({ full_name: 'o/r' }), 'test', 'node-22', {})).toEqual({
      repository: 'o/r', repositoryId: 123, sha: HEAD_SHA, branch: 'feature/x', prNumber: 7,
      workflow: 'CI', job: 'test', matrix: 'node-22', runId: 99, runAttempt: 1,
    });
  });

  it('uses head data for pull_request_target too', () => {
    const gh = { ...pr({ full_name: 'o/r' }), eventName: 'pull_request_target' };
    const ctx = buildUploadContext(gh, 'test', '', {});
    expect(ctx.sha).toBe(HEAD_SHA);
    expect(ctx.prNumber).toBe(7);
  });

  it('uses gh.sha and strips refs/heads/ for push events', () => {
    const ctx = buildUploadContext(push, 'test', '', {});
    expect(ctx.sha).toBe(SHA);
    expect(ctx.branch).toBe('main');
    expect(ctx.prNumber).toBeNull();
  });

  it('reads runAttempt from env, defaulting to 1 when missing or invalid', () => {
    expect(buildUploadContext(push, 'j', '', { GITHUB_RUN_ATTEMPT: '3' }).runAttempt).toBe(3);
    expect(buildUploadContext(push, 'j', '', {}).runAttempt).toBe(1);
    expect(buildUploadContext(push, 'j', '', { GITHUB_RUN_ATTEMPT: 'abc' }).runAttempt).toBe(1);
    expect(buildUploadContext(push, 'j', '', { GITHUB_RUN_ATTEMPT: '0' }).runAttempt).toBe(1);
  });
});

describe('buildUploadContext errors', () => {
  it('throws when a PR event has no pull_request payload', () => {
    const gh = { ...push, eventName: 'pull_request', ref: 'refs/pull/7/merge' };
    expect(() => buildUploadContext(gh, 'j', '', {})).toThrow(/pull_request/);
  });
  it('throws when the payload has no repository', () => {
    expect(() => buildUploadContext({ ...push, payload: {} }, 'j', '', {})).toThrow(/repository/);
  });
});

describe('isForkPullRequest', () => {
  it('is false for non-PR events', () => expect(isForkPullRequest(push)).toBe(false));
  it('is false for same-repo PRs', () => expect(isForkPullRequest(pr({ full_name: 'o/r' }))).toBe(false));
  it('is true when head repo is flagged fork', () =>
    expect(isForkPullRequest(pr({ fork: true, full_name: 'o/r' }))).toBe(true));
  it('is true when head repo differs from base repo', () =>
    expect(isForkPullRequest(pr({ full_name: 'someone/r' }))).toBe(true));
  it('is true when head repo is missing (deleted fork)', () =>
    expect(isForkPullRequest(pr(undefined))).toBe(true));
});
