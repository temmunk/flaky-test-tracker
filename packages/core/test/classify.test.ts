import { describe, expect, it } from 'vitest';
import { failingTests } from '../src/classify.js';
import { truncateMessage } from '../src/identity.js';
import type { NormalizedTestResult } from '../src/schema.js';

const r = (name: string, status: NormalizedTestResult['status']): NormalizedTestResult => ({
  framework: 'junit', suite: 'S', name, status, durationMs: 1,
});

describe('truncateMessage', () => {
  it('truncates to 4096', () => expect(truncateMessage('x'.repeat(5000))?.length).toBe(4096));
  it('passes undefined through', () => expect(truncateMessage(undefined)).toBeUndefined());
});

describe('failingTests', () => {
  it('fail -> failing', () => expect(failingTests([r('A', 'fail')])).toEqual([r('A', 'fail')]));
  it('fail then pass -> not failing', () => expect(failingTests([r('A', 'fail'), r('A', 'pass')])).toEqual([]));
  it('error -> failing', () => expect(failingTests([r('B', 'error')])).toEqual([r('B', 'error')]));
  it('skip -> not failing', () => expect(failingTests([r('C', 'skip')])).toEqual([]));
  it('duplicate fails -> one entry, the last', () => {
    const a = { ...r('A', 'fail'), failureMessage: 'first' };
    const b = { ...r('A', 'error'), failureMessage: 'last' };
    expect(failingTests([a, b])).toEqual([b]);
  });
});
