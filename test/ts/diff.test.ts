import { describe, expect, it } from "vitest";

import { unifiedDiff } from "../../src/diff.js";

describe("unifiedDiff", () => {
  it("returns an empty string for identical texts", () => {
    expect(unifiedDiff("a.py", "x\n", "x\n")).toBe("");
  });

  it("shows a changed line with context and a/ b/ headers", () => {
    const diff = unifiedDiff("a.py", "one\ntwo\nthree\n", "one\nTWO\nthree\n");
    expect(diff).toContain("--- a/a.py\n");
    expect(diff).toContain("+++ b/a.py\n");
    expect(diff).toContain("@@ -1,3 +1,3 @@\n");
    expect(diff).toContain(" one\n-two\n+TWO\n three\n");
  });

  it("splits distant changes into separate hunks", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line${i}`).join("\n") + "\n";
    const afterLines = before.trimEnd().split("\n");
    afterLines[0] = "changed0";
    afterLines[19] = "changed19";
    const diff = unifiedDiff("a.py", before, afterLines.join("\n") + "\n");
    expect(diff.match(/^@@ /gm)).toHaveLength(2);
  });

  it("marks a missing trailing newline", () => {
    const diff = unifiedDiff("a.py", "one\ntwo", "one\nTWO");
    expect(diff).toContain("\\ No newline at end of file");
  });

  it("uses the label as-is for stdin", () => {
    const diff = unifiedDiff("<stdin>", "a\n", "b\n");
    expect(diff).toContain("--- <stdin>\n");
    expect(diff).toContain("+++ <stdin>\n");
  });
});
