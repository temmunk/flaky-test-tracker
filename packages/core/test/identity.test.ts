import { describe, expect, it } from 'vitest';
import { testIdentity } from '../src/identity.js';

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
