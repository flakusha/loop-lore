// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Contracts for cross-vendor SKILL.md discovery and agent definitions.
 * Catalog rows never carry a skill body: bodies are materialized only when a
 * caller explicitly loads one skill.
 */

/** One authored skill source, in precedence order — the first match wins. */
export const SKILL_SOURCES = [
  { dir: ".agents/skills", tier: "repo-local", },
  { dir: ".claude/skills", tier: "vendored", },
  { dir: ".opencode/skills", tier: "vendored", },
  { dir: ".gemini/skills", tier: "community", },
] as const;

/** Provenance tier of one discovered skill. */
export type SkillTier = (typeof SKILL_SOURCES)[number]["tier"];

/** Operations exposed by the native `skills` tool. */
export type SkillOperation = "list" | "load" | "read";

/** One directory child from the injectable filesystem seam. */
export interface SkillFsEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
}

/** Filesystem seam; production uses node:fs/promises, tests use fixtures. */
export interface SkillFs {
  /** Immediate children; symlinks are named but never followed. */
  listEntries(path: string,): Promise<readonly SkillFsEntry[]>;
  readText(path: string,): Promise<string>;
  /**
   * File size in bytes. When absent, byte/token budgets are applied only
   * after the whole file has been read.
   */
  stat?(path: string,): Promise<{ size: number }>;
  /**
   * Canonical path with symlinks resolved. When absent, containment checks
   * are lexical only (a symlink inside a directory can escape it).
   */
  realpath?(path: string,): Promise<string>;
  /**
   * Write text to a path. Only instruction rollback needs it; fixtures that
   * never roll back may omit it.
   */
  writeText?(path: string, text: string,): Promise<void>;
}

/** Trust decision attached to one discovered skill. */
export interface SkillTrust {
  tier: SkillTier;
  source: string;
  acknowledged: boolean;
  quarantined: boolean;
}

/** Catalog row: metadata only, never a skill body. */
export interface SkillSummary {
  name: string;
  description: string;
  version?: string;
  tags: readonly string[];
  path: string;
  trust: SkillTrust;
}

/** Fully materialized skill — only returned by an explicit load. */
export interface SkillDocument extends SkillSummary {
  body: string;
  tools: readonly string[];
  relatedSkills: readonly string[];
}

/** One validation finding; findings never throw out of discovery. */
export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

/** Items plus the findings collected while discovering them. */
export interface DiscoveryResult<T,> {
  items: readonly T[];
  issues: readonly ValidationIssue[];
}

/**
 * Stable per-source identity for an explicit quarantine acknowledgement.
 * @param summary - catalog row (or any name/trust projection)
 * @returns `source:name`, so the same name in another vendor stays quarantined
 */
export function skillKey(summary: Pick<SkillSummary, "name" | "trust">,): string {
  return `${summary.trust.source}:${summary.name}`;
}
