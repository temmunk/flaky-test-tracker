import * as core from '@actions/core';
import * as github from '@actions/github';
import * as glob from '@actions/glob';
import { readFile } from 'node:fs/promises';
import type { GitHubContextLike } from './context.js';
import { run, type ActionDeps } from './main.js';

// Typed (no casts) so drift from @actions/* is a compile error.
const ctx = github.context;
const gh: GitHubContextLike = {
  eventName: ctx.eventName,
  sha: ctx.sha,
  ref: ctx.ref,
  workflow: ctx.workflow,
  runId: ctx.runId,
  // The webhook payload is an untyped index-signature object at the source; this is the one
  // unavoidable narrowing, and context.ts validates the fields it reads.
  payload: ctx.payload as GitHubContextLike['payload'],
};
const summary: ActionDeps['core']['summary'] = core.summary;

void run({
  core: {
    getInput: (name) => core.getInput(name, { required: name === 'files' || name === 'api-url' }),
    getIDToken: (aud) => core.getIDToken(aud),
    setOutput: (k, v) => core.setOutput(k, v),
    setFailed: (m) => core.setFailed(m),
    warning: (m) => core.warning(m),
    setSecret: (s) => core.setSecret(s),
    info: (m) => core.info(m),
    summary,
  },
  gh,
  globFiles: async (patterns) => {
    const globber = await glob.create(patterns.split(/[\n,]/).map((s) => s.trim()).filter(Boolean).join('\n'));
    return globber.glob();
  },
  readFile: (p) => readFile(p, 'utf8'),
  fetch,
  workspace: process.env.GITHUB_WORKSPACE,
});
