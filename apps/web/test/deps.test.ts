import { describe, expect, it } from "vitest";
import { normalizeAudience } from "../src/server/deps";

describe("normalizeAudience", () => {
  it("trims trailing slashes", () => {
    expect(normalizeAudience("https://x.test///")).toBe("https://x.test");
    expect(normalizeAudience("https://x.test")).toBe("https://x.test");
  });
});
