import type { UploadContext } from '@flaky/core';

/** Minimal structural subset of `@actions/github`'s `context` that this package reads. */
export interface GitHubContextLike {
  eventName: string;
  sha: string;
  ref: string;
  workflow: string;
  runId: number;
  payload: {
    pull_request?: {
      number: number;
      head: { sha: string; ref: string; repo?: { fork?: boolean; full_name: string } | null };
      base: { repo: { full_name: string } };
    };
    repository?: { id: number; full_name: string };
  };
}

const PR_EVENTS = new Set(['pull_request', 'pull_request_target']);

function parseRunAttempt(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * Build the upload context from the GitHub Actions context.
 * `env` is injectable for testing; it supplies GITHUB_RUN_ATTEMPT (missing/invalid -> 1).
 */
export function buildUploadContext(
  gh: GitHubContextLike,
  job: string,
  matrix: string,
  env: NodeJS.ProcessEnv = process.env,
): UploadContext {
  const repo = gh.payload.repository;
  if (!repo) throw new Error('event payload has no repository');
  const isPrEvent = PR_EVENTS.has(gh.eventName);
  const pr = isPrEvent ? gh.payload.pull_request : undefined;
  if (isPrEvent && !pr) throw new Error(`${gh.eventName} event payload has no pull_request`);
  return {
    repository: repo.full_name,
    repositoryId: repo.id,
    sha: pr ? pr.head.sha : gh.sha,
    branch: pr ? pr.head.ref : gh.ref.replace(/^refs\/heads\//, ''),
    prNumber: pr ? pr.number : null,
    workflow: gh.workflow,
    job,
    matrix,
    runId: gh.runId,
    runAttempt: parseRunAttempt(env.GITHUB_RUN_ATTEMPT),
  };
}

/** True for PRs from forks. A missing head repo (deleted fork) counts as a fork: fail-safe, it cannot get OIDC either. */
export function isForkPullRequest(gh: GitHubContextLike): boolean {
  const pr = PR_EVENTS.has(gh.eventName) ? gh.payload.pull_request : undefined;
  if (!pr) return false;
  const head = pr.head.repo;
  if (!head) return true;
  return head.fork === true || head.full_name !== pr.base.repo.full_name;
}
