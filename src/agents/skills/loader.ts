// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 350
// ponytail: version snapshot/diff/rollback stay beside the loader per ticket AC; split into versions.ts if version features grow.

/**
 * Cross-vendor skill discovery. Vendor order is fixed by SKILL_SOURCES; the
 * first skill with a given name wins and lower-priority duplicates are
 * reported, never merged. Non-repo sources are quarantined until their exact
 * `source:name` key is acknowledged.
 */
import { createHash, } from "node:crypto";
import fs from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, } from "node:path";
import { parseFrontmatter, } from "./frontmatter";
import { type AgentDefinition, parseAgentDefinition, parseSkillMetadata, } from "./schema";
import {
  type DiscoveryResult,
  SKILL_SOURCES,
  type SkillDocument,
  type SkillFs,
  type SkillFsEntry,
  skillKey,
  type SkillSummary,
  type SkillTrust,
  type ValidationIssue,
} from "./types";

const NO_ACKS: ReadonlySet<string> = new Set();

/**
 * Whether a filesystem error is simply a missing directory.
 * @param error - caught error
 * @returns true for ENOENT
 */
function isMissing(error: unknown,): boolean {
  return error instanceof Error && "code" in error && (error as { code?: unknown }).code === "ENOENT";
}

/** Production filesystem seam: symlinks are never followed. */
export const skillFs: SkillFs = {
  listEntries: async (path: string,) => {
    try {
      const entries = await fs.readdir(path, { withFileTypes: true, },);
      return entries.map((entry,) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isFile: entry.isFile(),
      }));
    } catch (error) {
      if (isMissing(error,)) { return []; }
      throw error;
    }
  },
  readText: (path: string,) => fs.readFile(path, "utf8",),
  stat: async (path: string,) => ({ size: (await fs.stat(path,)).size, }),
  realpath: (path: string,) => fs.realpath(path,),
  writeText: (path: string, text: string,) => fs.writeFile(path, text, "utf8",),
};

/**
 * Read one directory's children, reporting unreadable dirs as findings.
 * @param fs - filesystem seam
 * @param path - directory to list
 * @param issues - finding sink
 * @returns directory entries in lexical order
 */
async function entriesOf(
  fs: SkillFs,
  path: string,
  issues: ValidationIssue[],
): Promise<readonly SkillFsEntry[]> {
  try {
    return [...await fs.listEntries(path,),].sort((a, b,) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  } catch (error) {
    issues.push({ path, code: "dir_unreadable", message: String(error,), },);
    return [];
  }
}

/** Options shared by every skill loader call. */
export interface LoadSkillsOptions {
  /** Workspace root; all discovery paths are relative to it. */
  root: string;
  /** Explicit `source:name` keys allowed out of quarantine. */
  acknowledged?: ReadonlySet<string>;
  /** Injected filesystem (tests); defaults to node:fs/promises. */
  fs?: SkillFs;
}

/**
 * Discover the deferred catalog: metadata only, no SKILL.md bodies.
 * @param options - see {@link LoadSkillsOptions}
 * @returns catalog rows in precedence order plus validation findings
 * @throws when the injected filesystem fails unexpectedly
 */
export async function loadSkillCatalog(options: LoadSkillsOptions,): Promise<DiscoveryResult<SkillSummary>> {
  const fs = options.fs ?? skillFs;
  const acknowledged = options.acknowledged ?? NO_ACKS;
  const items: SkillSummary[] = [];
  const issues: ValidationIssue[] = [];
  const names = new Set<string>();

  for (const source of SKILL_SOURCES) {
    const dir = join(options.root, source.dir,);
    for (const entry of (await entriesOf(fs, dir, issues,)).filter((item,) => item.isDirectory)) {
      const path = join(dir, entry.name, "SKILL.md",);
      // The lexical join cannot see symlinks: a SKILL.md link inside the
      // skill dir can point anywhere, and readText would follow it, letting
      // an out-of-tree file be catalogued (and later materialized as a skill
      // body) under this source's trust tier. Re-check the resolved target
      // inside the skill directory -- the same confinement readSkillFile
      // applies -- and skip the skill with a finding on escape.
      if (fs.realpath) {
        try {
          const realDir = await fs.realpath(join(dir, entry.name,),);
          const realTarget = await fs.realpath(path,);
          const inside = relative(realDir, realTarget,);
          if (inside === "" || inside.startsWith("..",) || isAbsolute(inside,)) {
            issues.push({
              path,
              code: "skill_symlink_escape",
              message: "SKILL.md resolves outside the skill directory",
            },);

            continue;
          }
        } catch {
          // Missing or broken target: the read below reports it unreadable.
        }
      }

      let text: string;
      try {
        text = await fs.readText(path,);
      } catch (error) {
        issues.push({ path, code: "skill_unreadable", message: String(error,), },);
        continue;
      }

      const frontmatter = parseFrontmatter(text,);
      const name = frontmatter.fields.name ?? entry.name;
      const ack = acknowledged.has(`${source.dir}:${name}`,);
      const trust: SkillTrust = {
        tier: source.tier,
        source: source.dir,
        acknowledged: ack,
        quarantined: source.tier !== "repo-local" && !ack,
      };

      const parsed = parseSkillMetadata({ frontmatter, path, trust, },);
      issues.push(...parsed.issues,);
      if (!parsed.summary) { continue; }
      const summary = parsed.summary;
      if (names.has(summary.name,)) {
        issues.push({
          path,
          code: "skill_shadowed",
          message: `${summary.name} is shadowed by a higher-precedence source`,
        },);

        continue;
      }

      names.add(summary.name,);
      items.push(summary,);
    }
  }

  return { items, issues, };
}

/** Options for loading one full skill document. */
export interface LoadSkillOptions extends LoadSkillsOptions {
  /** Catalog name to materialize. */
  name: string;
}

/**
 * Materialize one skill's body on demand.
 * The body is instruction text only: it is read, never executed.
 * @param options - see {@link LoadSkillOptions}
 * @returns the full document, or undefined for an unknown name
 * @throws when the skill file cannot be read
 */
export async function loadSkillDocument(options: LoadSkillOptions,): Promise<SkillDocument | undefined> {
  const fs = options.fs ?? skillFs;
  const { items, } = await loadSkillCatalog(options,);
  const summary = items.find((skill,) => skill.name === options.name);
  if (!summary || summary.trust.quarantined) { return undefined; }
  const frontmatter = parseFrontmatter(await fs.readText(summary.path,),);
  return {
    ...summary,
    body: frontmatter.body,
    tools: frontmatter.lists["metadata.agents.tools"] ?? frontmatter.lists.tools ?? [],
    relatedSkills: frontmatter.lists["metadata.agents.related_skills"] ?? frontmatter.lists.related_skills ?? [],
  };
}

/** Options for reading an auxiliary file inside one skill directory. */
export interface ReadSkillFileOptions extends LoadSkillOptions {
  /** Path relative to that skill's directory; traversal is refused. */
  file: string;
}

/**
 * Read one auxiliary file scoped strictly to the named skill's directory.
 * @param options - see {@link ReadSkillFileOptions}
 * @returns the file's text
 * @throws when the skill is unknown or the path escapes its directory
 */
export async function readSkillFile(options: ReadSkillFileOptions,): Promise<string> {
  const fs = options.fs ?? skillFs;
  const { items, } = await loadSkillCatalog(options,);
  const summary = items.find((skill,) => skill.name === options.name);
  if (!summary) { throw new Error(`unknown skill "${options.name}"`,); }
  if (summary.trust.quarantined) {
    throw new Error(`skill "${options.name}" is quarantined; acknowledge ${skillKey(summary,)}`,);
  }

  const dir = dirname(summary.path,);
  const target = resolve(dir, options.file,);
  const assertInside = (base: string, candidate: string,): void => {
    const inside = relative(base, candidate,);
    if (inside === "" || inside.startsWith("..",) || isAbsolute(inside,)) {
      throw new Error("skill file path escapes the skill directory",);
    }
  };

  assertInside(dir, target,);
  // Lexical containment cannot see symlinks: a link inside the skill dir can
  // point anywhere. Re-check the resolved target when the fs can resolve.
  if (fs.realpath) {
    const realDir = await fs.realpath(dir,);
    const realTarget = await fs.realpath(target,);
    assertInside(realDir, realTarget,);
  }

  return fs.readText(target,);
}

/** An instruction-only version snapshot; config is never part of a version. */
export interface SkillVersionSnapshot {
  /** Skill identity (not config). */
  name: string;
  /** Content address of the instruction text. */
  id: string;
  /** The SKILL.md body — instructions only, no frontmatter config. */
  instruction: string;
  /** ISO timestamp supplied by the caller or captured at snapshot time. */
  createdAt: string;
}

/** Result of comparing two instruction snapshots. */
export interface SkillVersionDiff {
  changed: boolean;
  fromId: string;
  toId: string;
  added: readonly string[];
  removed: readonly string[];
}

/** Options for {@link snapshotSkillVersion}. */
export interface SnapshotSkillOptions extends LoadSkillOptions {
  /** Fixed timestamp for deterministic callers; defaults to the current time. */
  createdAt?: string;
}

/**
 * Capture one skill's instruction text as a content-addressed version.
 * Frontmatter config (description, tags, tools, trust) is deliberately not
 * included: versions describe instructions only.
 * @param options - see {@link SnapshotSkillOptions}
 * @returns the instruction-only snapshot
 * @throws when the skill is unknown or quarantined
 */
export async function snapshotSkillVersion(options: SnapshotSkillOptions,): Promise<SkillVersionSnapshot> {
  const document = await loadSkillDocument(options,);
  if (!document) { throw new Error(`unknown or quarantined skill "${options.name}"`,); }
  const instruction = document.body;
  return {
    name: document.name,
    id: createHash("sha256",).update(instruction,).digest("hex",),
    instruction,
    createdAt: options.createdAt ?? new Date().toISOString(),
  };
}

/**
 * Compare two instruction snapshots line by line.
 * @param from - older snapshot
 * @param to - newer snapshot
 * @returns ids, a change flag and the lines present on only one side
 */
export function diffSkillVersions(
  from: SkillVersionSnapshot,
  to: SkillVersionSnapshot,
): SkillVersionDiff {
  const counts = (lines: readonly string[],): Map<string, number> => {
    const result = new Map<string, number>();
    for (const line of lines) { result.set(line, (result.get(line,) ?? 0) + 1,); }
    return result;
  };

  const fromCounts = counts(from.instruction.split("\n",),);
  const toCounts = counts(to.instruction.split("\n",),);
  // ponytail: line-multiset diff (no ordering or hunks); add an LCS patch when callers need real hunks.
  const onlyIn = (base: Map<string, number>, other: Map<string, number>,): string[] => {
    const result: string[] = [];
    for (const [line, count,] of base) {
      for (let i = 0; i < count - (other.get(line,) ?? 0); i += 1) { result.push(line,); }
    }

    return result.sort();
  };

  const added = onlyIn(toCounts, fromCounts,);
  const removed = onlyIn(fromCounts, toCounts,);
  return {
    changed: from.instruction !== to.instruction,
    fromId: from.id,
    toId: to.id,
    added,
    removed,
  };
}

/** Options for {@link rollbackSkillVersion}. */
export interface RollbackSkillOptions extends LoadSkillOptions {
  /** Snapshot whose instruction text restores the skill. */
  snapshot: SkillVersionSnapshot;
}

/**
 * Restore a snapshot's instruction text without touching current config.
 * @param options - see {@link RollbackSkillOptions}
 * @throws when the skill is unknown, quarantined, mismatched or unwritable
 */
export async function rollbackSkillVersion(options: RollbackSkillOptions,): Promise<SkillVersionSnapshot> {
  const fs = options.fs ?? skillFs;
  if (!fs.writeText) { throw new Error("filesystem seam cannot write skill files",); }
  const { items, } = await loadSkillCatalog(options,);
  const summary = items.find((skill,) => skill.name === options.name);
  if (!summary) { throw new Error(`unknown skill "${options.name}"`,); }
  if (summary.trust.quarantined) {
    throw new Error(`skill "${options.name}" is quarantined; acknowledge ${skillKey(summary,)}`,);
  }

  if (options.snapshot.name !== summary.name) { throw new Error("snapshot belongs to a different skill",); }

  const current = parseFrontmatter(await fs.readText(summary.path,),);
  await fs.writeText(summary.path, current.head + options.snapshot.instruction,);
  return options.snapshot;
}

/** Options for loading `.agents/agents/*.md` definitions. */
export interface LoadAgentDefinitionsOptions extends LoadSkillsOptions {
  /** Known skill names for reference validation; omit to skip that check. */
  knownSkills?: ReadonlySet<string>;
}

/**
 * Discover and validate agent definitions (skills references only — no tools).
 * @param options - see {@link LoadAgentDefinitionsOptions}
 * @returns validated definitions plus findings
 * @throws when the injected filesystem fails unexpectedly
 */
export async function loadAgentDefinitions(
  options: LoadAgentDefinitionsOptions,
): Promise<DiscoveryResult<AgentDefinition>> {
  const fs = options.fs ?? skillFs;
  const dir = join(options.root, ".agents/agents",);
  const issues: ValidationIssue[] = [];
  const definitions: AgentDefinition[] = [];
  const names = new Set<string>();
  const files = (await entriesOf(fs, dir, issues,)).filter((entry,) => entry.isFile && entry.name.endsWith(".md",));

  for (const entry of files) {
    const path = join(dir, entry.name,);
    let text: string;
    try {
      text = await fs.readText(path,);
    } catch (error) {
      issues.push({ path, code: "agent_unreadable", message: String(error,), },);
      continue;
    }

    const parsed = parseAgentDefinition({
      frontmatter: parseFrontmatter(text,),
      path,
      knownSkills: options.knownSkills,
    },);

    issues.push(...parsed.issues,);
    if (!parsed.definition) { continue; }
    if (names.has(parsed.definition.name,)) {
      issues.push({
        path,
        code: "agent_duplicate",
        message: `duplicate agent definition "${parsed.definition.name}"`,
      },);

      continue;
    }

    names.add(parsed.definition.name,);
    definitions.push(parsed.definition,);
  }

  return { items: definitions, issues, };
}

/** Re-export for callers that acknowledge a skill after operator review. */
export { skillKey, };
