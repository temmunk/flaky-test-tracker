import { describe, expect, it } from 'vitest';
import { fitField, testIdentity } from '../src/identity.js';

describe('testIdentity', () => {
  const base = { framework: 'junit', suite: 'S', name: 'n' } as const;
  it('is deterministic 64-char hex', () => {
    expect(testIdentity(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(testIdentity(base)).toBe(testIdentity({ ...base }));
  });
  it('differs by framework, suite, name', () => {
    const id = testIdentity(base);
    expect(testIdentity({ ...base, framework: 'testng' })).not.toBe(id);
    expect(testIdentity({ ...base, suite: 'T' })).not.toBe(id);
    expect(testIdentity({ ...base, name: 'm' })).not.toBe(id);
  });
});

describe('fitField', () => {
  it('leaves short values alone', () => expect(fitField('abc', 10)).toBe('abc'));
  it('fits long values within max with a stable hash suffix', () => {
    const v = 'x'.repeat(5000);
    const out = fitField(v, 2048);
    expect(out.length).toBeLessThanOrEqual(2048);
    expect(out).toMatch(/…#[0-9a-f]{8}$/);
    expect(fitField(v, 2048)).toBe(out);
  });
  it('keeps distinct long values with the same prefix distinct', () => {
    const prefix = 'p'.repeat(2048);
    expect(fitField(prefix + 'a', 2048)).not.toBe(fitField(prefix + 'b', 2048));
  });
});
