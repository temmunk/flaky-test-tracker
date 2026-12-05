import { z } from 'zod';

export const Framework = z.enum(['junit', 'testng', 'cucumber']);
export type Framework = z.infer<typeof Framework>;

export const TestStatus = z.enum(['pass', 'fail', 'error', 'skip']);
export type TestStatus = z.infer<typeof TestStatus>;

export const NormalizedTestResult = z.object({
  framework: Framework,
  suite: z.string().max(1024),
  name: z.string().max(2048),
  file: z.string().max(1024).optional(),
  status: TestStatus,
  durationMs: z.number().int().nonnegative(),
  failureMessage: z.string().max(4096).optional(),
  /** Report file the result came from; reruns only clear failures within the same report. */
  report: z.string().max(1024).optional(),
});
export type NormalizedTestResult = z.infer<typeof NormalizedTestResult>;

export const UploadContext = z.object({
  repository: z.string(), // "owner/name"
  repositoryId: z.number().int(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  branch: z.string(),
  prNumber: z.number().int().nullable(),
  workflow: z.string(),
  job: z.string(),
  matrix: z.string().default(''),
  runId: z.number().int(),
  runAttempt: z.number().int().min(1),
});
export type UploadContext = z.infer<typeof UploadContext>;

export const UploadPayload = z.object({
  version: z.literal(1),
  context: UploadContext,
  results: z.array(NormalizedTestResult).max(500_000),
});
export type UploadPayload = z.infer<typeof UploadPayload>;

export const FailureRef = z.object({ testId: z.string(), suite: z.string(), name: z.string() });
export type FailureRef = z.infer<typeof FailureRef>;

export const VerdictResponse = z.object({
  runId: z.string(),
  totals: z.object({ tests: z.number(), failures: z.number() }),
  quarantined: z.array(FailureRef),
  unquarantined: z.array(FailureRef),
  verdict: z.enum(['pass', 'fail']),
});
export type VerdictResponse = z.infer<typeof VerdictResponse>;
