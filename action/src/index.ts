import * as core from '@actions/core';
import * as github from '@actions/github';
import * as glob from '@actions/glob';
import { readFile } from 'node:fs/promises';
import { run } from './main.js';

void run({
  core: {
    getInput: (name) => core.getInput(name, { required: name === 'files' || name === 'api-url' }),
    getIDToken: (aud) => core.getIDToken(aud),
    setOutput: (k, v) => core.setOutput(k, v),
    setFailed: (m) => core.setFailed(m),
    warning: (m) => core.warning(m),
    info: (m) => core.info(m),
    summary: core.summary as never,
  },
  gh: github.context as never,
  globFiles: async (patterns) => {
    const globber = await glob.create(patterns.split(/[\n,]/).map((s) => s.trim()).filter(Boolean).join('\n'));
    return globber.glob();
  },
  readFile: (p) => readFile(p, 'utf8'),
  fetch,
});
