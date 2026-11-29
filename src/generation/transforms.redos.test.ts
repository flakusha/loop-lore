// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ReDoS regression tests for the regex-transform pipeline
 * (TASK-add-security-regression-tests-for-critical-high-bugs — ReDoS family;
 * upstream fixes 5c73739/1330c1f made user-config patterns safe to compile).
 *
 * `applyRegexTransforms` compiles untrusted config/import patterns through
 * `compileSafeRegExp`. The safe-compiler itself has unit + property tests in
 * packages/core; what was UNPINNED is the pipeline contract: a hostile
 * pattern must be silently skipped (never run, never listed as applied) and
 * must not alter the text — with NO wall-clock dependence (compile-time
 * rejection is immediate, so these tests are deterministic).
 *
 * A regression (calling `new RegExp` directly, dropping the length cap, or
 * bypassing the shape check) makes the hostile cases hang catastrophically
 * or report `applied` entries — either way these tests fail fast.
 */
import { describe, expect, it, } from "bun:test";
import type { RegexTransform, } from "../config/schema";
import { MAX_SAFE_PATTERN_LENGTH, } from "../utils/safe-regexp";
import { applyRegexTransforms, } from "./transforms";

/** Adversarial input for nested-quantifier backtracking (classic `(a+)+$` killer). */
const ADVERSARIAL = `${"a".repeat(32,)}b`;

/** Over-length pattern: valid syntax, but past the compile cap. */
const LONG_PATTERN = `${"a".repeat(MAX_SAFE_PATTERN_LENGTH,)}+`;

function hostile(pattern: string,): RegexTransform[] {
  return [{ name: "hostile", pattern, replacement: "REPLACED", enabled: true, },];
}

describe("applyRegexTransforms — hostile patterns are skipped, never run", () => {
  it("nested-quantifier pattern (a+)+$ is skipped and leaves the text unchanged", () => {
    const result = applyRegexTransforms(ADVERSARIAL, hostile("(a+)+$",),);
    expect(result.text,).toBe(ADVERSARIAL,);
    expect(result.applied,).toEqual([],);
    expect(result.text.includes("REPLACED",),).toBe(false,);
  });

  it("overlapping-alternation pattern (a|aa)+$ is skipped", () => {
    const result = applyRegexTransforms(ADVERSARIAL, hostile("(a|aa)+$",),);
    expect(result.text,).toBe(ADVERSARIAL,);
    expect(result.applied,).toEqual([],);
  });

  it("a pattern past the safe length cap is skipped", () => {
    expect(LONG_PATTERN.length,).toBeGreaterThan(MAX_SAFE_PATTERN_LENGTH,);
    const result = applyRegexTransforms(ADVERSARIAL, hostile(LONG_PATTERN,),);
    expect(result.text,).toBe(ADVERSARIAL,);
    expect(result.applied,).toEqual([],);
  });

  it("a quantified-group chain ((a{2,3}){2,}) is skipped, not run", () => {
    const result = applyRegexTransforms(ADVERSARIAL, hostile("(a{2,3}){2,}",),);
    expect(result.applied,).toEqual([],);
  });

  it("control: a safe bounded pattern still applies normally", () => {
    const result = applyRegexTransforms("hello   world", hostile("\\s+",),);
    expect(result.text,).toBe("helloREPLACEDworld",);
    expect(result.applied,).toHaveLength(1,);
    expect(result.applied[0]?.name,).toBe("hostile",);
  });

  it("a hostile pattern does not prevent later safe transforms from running", () => {
    const transforms: RegexTransform[] = [
      { name: "hostile", pattern: "(a+)+$", replacement: "X", enabled: true, },
      { name: "safe", pattern: "\\s+", replacement: " ", enabled: true, },
    ];

    const result = applyRegexTransforms("padded    text", transforms,);
    expect(result.text,).toBe("padded text",);
    expect(result.applied.map((t,) => t.name),).toEqual(["safe",],);
  });
});
