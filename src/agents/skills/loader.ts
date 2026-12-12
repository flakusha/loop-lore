// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Cross-vendor skill discovery. Vendor order is fixed by SKILL_SOURCES; the
 * first skill with a given name wins and lower-priority duplicates are
 * reported, never merged. Non-repo sources are quarantined until their exact
 * `source:name` key is acknowledged.
 */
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
 * Whether a path stays strictly inside a directory.
 * @param dir - containing directory
 * @param target - absolute target path
 * @returns true when the target is below the directory
 */
function contained(dir: string, target: string,): boolean {
  const inside = relative(dir, target,);
  return inside !== "" && !inside.startsWith("..",) && !isAbsolute(inside,);
}

/**
 * Whether a target still lands inside the skill directory once symlinks are
 * resolved: a link inside the directory can point anywhere and the lexical
 * check cannot see that.
 * @param fs - filesystem seam
 * @param dir - skill directory
 * @param target - absolute target path
 * @returns true when the resolved target stays inside the resolved directory
 */
async function resolvesInside(fs: SkillFs, dir: string, target: string,): Promise<boolean> {
  const realpath = fs.realpath;
  if (!realpath) { return true; }
  try {
    const resolvedDir = await realpath.call(fs, dir,);
    const resolvedTarget = await realpath.call(fs, target,);
    return contained(resolvedDir, resolvedTarget,);
  } catch {
    // An unresolvable path cannot be read either; the read reports it.
    return true;
  }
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
// hint: Logic changed on both sides. Requires understanding intent of each change.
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
