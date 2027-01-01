// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// packages/core/src/config/load/upgrade-merge.ts — pure config upgrade merge

import { setByPath, } from "./parse";

/**
 * Explicit old -> new dot-path renames, applied before defaults are added.
 * Empty until a rename is verified in shipped config history: inventing
 * migrations would silently move user values. Unknown keys are never touched.
 */
export const CONFIG_KEY_MIGRATIONS: Readonly<Record<string, string>> = Object.freeze({},);

/** Marker written above an appended block so operators can see the upgrade. */
export const UPGRADE_COMMENT_MARKER = "# config upgrade: added missing keys (see boot log)";

/**
 * Read a dot path without trusting absent intermediate keys.
 * @returns Whether the path exists and its value.
 */
export function readConfigPath(object: object, dotPath: string,): { found: boolean; value: unknown } {
  let current: object = object;
  for (const part of dotPath.split(".",)) {
    if (!Object.hasOwn(current, part,)) { return { found: false, value: undefined, }; }
    const next = Reflect.get(current, part,);
    if (typeof next !== "object" || next === null || Array.isArray(next,)) {
      return { found: true, value: next, };
    }

    current = next;
  }

  return { found: true, value: current, };
}

function deletePath(object: object, dotPath: string,): void {
  const parts = dotPath.split(".",);
  let current: object = object;
  for (const part of parts.slice(0, -1,)) {
    if (!Object.hasOwn(current, part,)) { return; }
    const next = Reflect.get(current, part,);
    if (typeof next !== "object" || next === null || Array.isArray(next,)) { return; }
    current = next;
  }

  Reflect.deleteProperty(current, parts.at(-1,) ?? "",);
}

function leafPaths(value: object, prefix = "",): string[] {
  const paths: string[] = [];
  for (const [key, child,] of Object.entries(value,)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (typeof child === "object" && child !== null && !Array.isArray(child,) && Object.keys(child,).length > 0) {
      paths.push(...leafPaths(child, path,),);
    } else {
      paths.push(path,);
    }
  }

  return paths;
}

interface MergeMissingKeysOptions {
  /** Current binary defaults (leaf values keyed by dot path). */
  defaults: object;
  /** Parsed operator config, never mutated. */
  existing: object;
  /** Renames to apply before defaults; defaults to the documented map. */
  migrations?: Readonly<Record<string, string>>;
}

interface MergeMissingKeysResult {
  merged: Record<string, unknown>;
  /** Dot paths actually added, in migration-then-default order. */
  addedKeys: string[];
}

/**
 * Deep-merge missing keys only, after applying explicit key migrations.
 * Present values (including null and explicit undefined) always win; arrays
 * are replaced as whole leaves, so user array edits survive untouched.
 * @param options - Defaults, existing config and optional migration map.
 * @returns A fresh merged object and the dot paths that were added.
 */
export function mergeMissingConfigKeys(
  { defaults, existing, migrations = CONFIG_KEY_MIGRATIONS, }: MergeMissingKeysOptions,
): MergeMissingKeysResult {
  const merged = structuredClone(existing,) as Record<string, unknown>;
  const addedKeys: string[] = [];

  for (const [from, to,] of Object.entries(migrations,)) {
    const legacy = readConfigPath(existing, from,);
    if (legacy.found && !readConfigPath(merged, to,).found) {
      setByPath(merged, to, legacy.value,);
      deletePath(merged, from,);
      addedKeys.push(to,);
    }
  }

  for (const path of leafPaths(defaults,)) {
    if (readConfigPath(merged, path,).found) { continue; }
    setByPath(merged, path, readConfigPath(defaults, path,).value,);
    addedKeys.push(path,);
  }

  return { merged, addedKeys, };
}

interface FillMissingPathsOptions {
  target: object;
  source: object;
  paths: readonly string[];
}

/**
 * Copy only the listed paths that are absent from the target. Used at boot so
 * an in-memory env override is never replaced by a newly generated value.
 * @param options - Target config, source values and paths to consider.
 * @returns A fresh config with the missing paths filled.
 */
export function fillMissingConfigPaths(
  { target, source, paths, }: FillMissingPathsOptions,
): Record<string, unknown> {
  const filled = structuredClone(target,) as Record<string, unknown>;
  for (const path of paths) {
    const value = readConfigPath(source, path,);
    if (value.found && !readConfigPath(filled, path,).found) {
      setByPath(filled, path, value.value,);
    }
  }

  return filled;
}

interface AppendYamlKeysOptions {
  /** Exact bytes of the existing YAML file. */
  original: string;
  /** Dot path -> value for each key the merge added. */
  added: Readonly<Record<string, unknown>>;
}

interface Insertion {
  index: number;
  lines: string[];
}

function sectionEnd(lines: string[], from: number, indent: number,): number {
  for (let index = from; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#",)) { continue; }
    if (line.length - line.trimStart().length <= indent) { return index; }
  }

  return lines.length;
}

function findSection(lines: string[], path: string,): { start: number; end: number; indent: number } | undefined {
  const parts = path.split(".",);
  const stack: { indent: number; key: string }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#",)) { continue; }
    const match = /^(\s*)([A-Za-z_][\w.-]*):(?:\s|$)/.exec(line,);
    if (!match) { continue; }
    const indent = (match[1] ?? "").length;
    let top = stack.at(-1,);
    while (top !== undefined && top.indent >= indent) {
      stack.pop();
      top = stack.at(-1,);
    }

    stack.push({ indent, key: match[2] ?? "", },);
    if (stack.length === parts.length && stack.every((entry, at,) => entry.key === parts[at])) {
      return { start: index, end: sectionEnd(lines, index + 1, indent,), indent, };
    }
  }

  return undefined;
}

function renderTree(tree: object, indent: string, out: string[],): void {
  for (const [key, value,] of Object.entries(tree,)) {
    if (typeof value === "object" && value !== null && !Array.isArray(value,) && Object.keys(value,).length > 0) {
      out.push(`${indent}${key}:`,);
      renderTree(value, `${indent}  `, out,);
    } else {
      out.push(`${indent}${key}: ${Bun.YAML.stringify(value,).trimEnd()}`,);
    }
  }
}

/**
 * Append missing YAML keys as new lines only, leaving every existing line
 * byte-identical (comments included). Nested keys are inserted at the end of
 * the containing block; absent top-level keys are appended at EOF.
 * @param options - Original YAML text and the added dot-path values.
 * @returns The upgraded YAML text.
 * @throws If the original YAML cannot be parsed.
 */
export function appendMissingYamlKeys({ original, added, }: AppendYamlKeysOptions,): string {
  const parsed: unknown = Bun.YAML.parse(original,);
  const existing: object = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed,) ? parsed : {};
  const trailingNewline = original.endsWith("\n",);
  const lines = original.split("\n",);
  if (trailingNewline) { lines.pop(); }

  const groups = new Map<string, { tree: Record<string, unknown>; parent: string }>();
  for (const [path, value,] of Object.entries(added,)) {
    const parts = path.split(".",);
    let parent = "";
    for (let at = parts.length - 1; at > 0; at--) {
      const candidate = parts.slice(0, at,).join(".",);
      if (readConfigPath(existing, candidate,).found) {
        parent = candidate;
        break;
      }
    }

    const group = groups.get(parent,) ?? { tree: {}, parent, };
    const relative = parent === "" ? parts : parts.slice(parent.split(".",).length,);
    setByPath(group.tree, relative.join(".",), value,);
    groups.set(parent, group,);
  }

  const insertions: Insertion[] = [];
  for (const { tree, parent, } of groups.values()) {
    const section = parent === "" ? undefined : findSection(lines, parent,);
    if (section === undefined) {
      const block = [UPGRADE_COMMENT_MARKER,];
      renderTree(tree, "", block,);
      insertions.push({ index: lines.length, lines: block, },);
      continue;
    }

    const childLines = lines.slice(section.start + 1, section.end,);
    const childIndent = childLines.map((line,) => line.length - line.trimStart().length)
      .find((indent,) => indent > section.indent) ?? section.indent + 2;

    const block = [`${" ".repeat(childIndent,)}${UPGRADE_COMMENT_MARKER}`,];
    renderTree(tree, " ".repeat(childIndent,), block,);
    insertions.push({ index: section.end, lines: block, },);
  }

  insertions.sort((left, right,) => left.index - right.index);
  let offset = 0;
  for (const insertion of insertions) {
    lines.splice(insertion.index + offset, 0, ...insertion.lines,);
    offset += insertion.lines.length;
  }

  return `${lines.join("\n",)}${trailingNewline ? "\n" : ""}`;
}
