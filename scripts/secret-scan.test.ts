// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  formatHit,
  parseArgs,
  readPatches,
  scanAndReport,
  type SecretScanIo,
} from "./secret-scan";

const AWS = `AKIA${"A".repeat(16,)}`;

const AWS_PATCH = [
  "diff --git a/src/config.ts b/src/config.ts",
  "--- a/src/config.ts",
  "+++ b/src/config.ts",
  "@@ -7,1 +7,1 @@",
  `+const key = "${AWS}";`,
  "",
].join("\n",);

const CLEAN_PATCH = [
  "diff --git a/src/config.ts b/src/config.ts",
  "--- a/src/config.ts",
  "+++ b/src/config.ts",
  "@@ -7,1 +7,2 @@",
  "+const port = 8080;",
  '+const name = "service";',
  "",
].join("\n",);

const FIXTURE_PATCH = [
  "diff --git a/tests/fixtures/creds.fixture b/tests/fixtures/creds.fixture",
  "--- a/tests/fixtures/creds.fixture",
  "+++ b/tests/fixtures/creds.fixture",
  "@@ -1,1 +1,1 @@",
  `+const key = "${AWS}";`,
  "",
].join("\n",);

/** Silent I/O stub seeded with patch texts. */
function makeIo(patches: Record<string, string> = {},): SecretScanIo & { lines: string[] } {
  const lines: string[] = [];
  return {
    readFile: (path,) => {
      const text = patches[path];
      if (text === undefined) { throw new Error(`ENOENT: ${path}`,); }
      return text;
    },
    readStdin: () => patches["stdin"] ?? "",
    log: (line,) => void lines.push(line,),
    lines,
  };
}

describe("readPatches", () => {
  test("reads stdin when no files are given", () => {
    const io = makeIo({ stdin: CLEAN_PATCH, },);
    expect(readPatches([], io,),).toBe(CLEAN_PATCH,);
  });

  test("concatenates named patch files", () => {
    const io = makeIo({ "a.patch": CLEAN_PATCH, "b.patch": AWS_PATCH, },);
    expect(readPatches(["a.patch", "b.patch",], io,),).toBe(
      `${CLEAN_PATCH}\n${AWS_PATCH}`,
    );
  });

  test("throws on a missing patch file", () => {
    expect(() => readPatches(["missing.patch",], makeIo(),)).toThrow("ENOENT",);
  });
});

describe("formatHit", () => {
  test("cites file, line and kind", () => {
    expect(formatHit({ file: "src/config.ts", line: 7, kind: "aws_access_key", },),).toBe(
      "src/config.ts:7 aws_access_key",
    );
  });
});

describe("scanAndReport", () => {
  test("exit 0 and a clean summary on a clean patch", () => {
    const io = makeIo({ stdin: CLEAN_PATCH, },);
    expect(scanAndReport({ patches: [], allowlist: [], }, io,),).toBe(0,);
    expect(io.lines,).toEqual(["no secrets found",],);
  });

  test("exit 1 and a cited hit on an AWS-key patch", () => {
    const io = makeIo({ stdin: AWS_PATCH, },);
    expect(scanAndReport({ patches: [], allowlist: [], }, io,),).toBe(1,);
    expect(io.lines,).toEqual([
      "src/config.ts:7 aws_access_key",
      "1 secret hit(s) - commit rejected",
    ],);
  });

  test("allowlist suppresses fixture paths and keeps exit 0", () => {
    const io = makeIo({ stdin: FIXTURE_PATCH, },);
    expect(
      scanAndReport({ patches: [], allowlist: ["tests/fixtures/",], }, io,).valueOf(),
    ).toBe(0,);
  });

  test("allowlist does not suppress non-fixture paths", () => {
    const io = makeIo({ stdin: AWS_PATCH, },);
    expect(
      scanAndReport({ patches: [], allowlist: ["tests/fixtures/",], }, io,),
    ).toBe(1,);
  });

  test("multiple patch files are scanned together", () => {
    const io = makeIo({ "a.patch": CLEAN_PATCH, "b.patch": AWS_PATCH, },);
    expect(
      scanAndReport({ patches: ["a.patch", "b.patch",], allowlist: [], }, io,),
    ).toBe(1,);
    expect(io.lines,).toContain("src/config.ts:7 aws_access_key",);
  });
});

describe("parseArgs", () => {
  test("parses patch files and allowlist substrings", () => {
    const args = parseArgs(
      ["a.patch", "b.patch", "--allowlist", "tests/fixtures/", "--allowlist", "src/mocks/",],
    );
    expect(args.patches,).toEqual(["a.patch", "b.patch",],);
    expect(args.allowlist,).toEqual(["tests/fixtures/", "src/mocks/",],);
  });
});
