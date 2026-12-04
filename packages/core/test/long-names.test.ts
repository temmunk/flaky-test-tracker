import { describe, expect, it } from 'vitest';
import { NormalizedTestResult, parseCucumber, parseJUnit, parseTestNG } from '../src/index.js';

const longA = 'n'.repeat(4999) + 'a';
const longB = 'n'.repeat(4999) + 'b';
const longSuite = 's'.repeat(3000);

const junit = (name: string) =>
  `<testsuite name="${longSuite}"><testcase classname="${longSuite}" name="${name}"/></testsuite>`;
const testng = (name: string) =>
  `<testng-results><suite name="x"><test name="t"><class name="${longSuite}">` +
  `<test-method status="PASS" name="${name}" duration-ms="1"/></class></test></suite></testng-results>`;
const cucumber = (name: string) =>
  JSON.stringify([{ name: longSuite, elements: [{ type: 'scenario', name, steps: [] }] }]);

describe.each([
  ['junit', (n: string) => parseJUnit(junit(n))],
  ['testng', (n: string) => parseTestNG(testng(n))],
  ['cucumber', (n: string) => parseCucumber(cucumber(n))],
])('%s long names', (_label, parse) => {
  it('truncates a 5000-char name and long suite to schema limits', () => {
    const [r] = parse(longA);
    expect(r!.name.length).toBeLessThanOrEqual(2048);
    expect(r!.suite.length).toBeLessThanOrEqual(1024);
    expect(NormalizedTestResult.safeParse(r).success).toBe(true);
  });
  it('keeps two long names with the same prefix distinct', () => {
    expect(parse(longA)[0]!.name).not.toBe(parse(longB)[0]!.name);
  });
});
