// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The smallest YAML frontmatter reader that covers the SKILL.md standard:
 * scalars, folded/literal blocks, nested metadata and inline or block lists.
 * No YAML dependency and no evaluation — unknown shapes stay inert strings.
 */
export interface Frontmatter {
  /** Dotted key → scalar value. */
  fields: Record<string, string>;
  /** Dotted key → list values. */
  lists: Record<string, string[]>;
  /** Markdown after the closing delimiter. */
  body: string;
  /** Exact frontmatter prefix; head + body reconstructs the source verbatim. */
  head: string;
}

const KEY = /^([A-Za-z0-9_-]+):\s*(.*)$/;

/**
 * Strip optional matching quotes from one scalar.
 * @param value - raw YAML scalar
 * @returns the unquoted value
 */
function unquote(value: string,): string {
  if (value.length > 1 && (value[0] === '"' || value[0] === "'") && value.at(-1,) === value[0]) {
    return value.slice(1, -1,);
  }

  return value;
}

/**
 * Parse one inline `[a, b]` list, or return undefined for a scalar.
 * @param value - raw YAML scalar
 * @returns the list values, or undefined
 */
function inlineList(value: string,): string[] | undefined {
  if (!value.startsWith("[",) || !value.endsWith("]",)) { return undefined; }
  return value.slice(1, -1,).split(",",).map((item,) => unquote(item.trim(),)).filter((item,) => item !== "");
}

/**
 * Find the frontmatter-closing delimiter: a line that is exactly `---`.
 * Skips a `---` inside a block scalar when a later YAML-like `---` close exists.
 * @param source - normalized markdown source
 * @returns index of the `\n` before the closing `---`, or -1
 */
function findClose(source: string,): number {
  let i = 4;
  let blockIndent = -1;
  while (i < source.length) {
    const nl = source.indexOf("\n", i,);
    const lineEnd = nl === -1 ? source.length : nl;
    const line = source.slice(i, lineEnd,);

    if (blockIndent >= 0) {
      if (line.trim() === "" || line.length - line.trimStart().length > blockIndent) {
        i = lineEnd + 1;
        continue;
      }

      if (line === "---" && hasLaterClose(source, lineEnd + 1,)) {
        i = lineEnd + 1;
        continue;
      }

      blockIndent = -1;
    }

    if (line === "---") { return i - 1; }

    const indent = line.length - line.trimStart().length;
    const match = KEY.exec(line.trim(),);
    if (match) {
      const raw = match[2] ?? "";
      if (raw === ">" || raw === "|") { blockIndent = indent; }
    }

    i = lineEnd + 1;
  }

  return -1;
}

/**
 * Detect a later exact `---` close after an ambiguous block-scalar `---`.
 * @param source - normalized markdown source
 * @param from - scan start index
 * @returns true when YAML-like content appears before a later `---`
 */
function hasLaterClose(source: string, from: number,): boolean {
  let i = from;
  let sawYaml = false;
  while (i < source.length) {
    const nl = source.indexOf("\n", i,);
    const lineEnd = nl === -1 ? source.length : nl;
    const line = source.slice(i, lineEnd,);
    if (line === "---") { return sawYaml; }
    if (line.length > 0 && line[0] !== " " && line[0] !== "\t" && KEY.test(line,)) { sawYaml = true; }
    i = lineEnd + 1;
  }

  return false;
}

/**
 * Parse YAML frontmatter and its body. Malformed or absent frontmatter yields
 * empty metadata rather than throwing; callers validate required fields.
 * @param text - whole markdown file
 * @returns parsed fields, lists and body
 */
export function parseFrontmatter(text: string,): Frontmatter {
  const source = text.replace(/\r\n/g, "\n",);
  const empty: Frontmatter = { fields: {}, lists: {}, head: "", body: source, };
  if (!source.startsWith("---\n",)) { return empty; }

  const close = findClose(source,);
  if (close === -1) { return empty; }
  const lines = source.slice(4, close,).split("\n",);
  const fields: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const stack: { indent: number; key: string }[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#",)) {
      i += 1;
      continue;
    }

    const indent = line.length - line.trimStart().length;
    while (stack.length > 0 && stack.at(-1,)!.indent >= indent) { stack.pop(); }
    const keyPath = stack.map((entry,) => entry.key).join(".",);

    if (trimmed.startsWith("- ",) && keyPath !== "") {
      (lists[keyPath] ??= []).push(unquote(trimmed.slice(2,),),);
      i += 1;
      continue;
    }

    const match = KEY.exec(trimmed,);
    if (!match) {
      i += 1;
      continue;
    }

    const [, key, raw = "",] = match;
    stack.push({ indent, key: key!, },);
    const flat = stack.map((entry,) => entry.key).join(".",);

    if (raw === ">" || raw === "|") {
      const block: string[] = [];
      i += 1;
      while (i < lines.length) {
        const next = lines[i]!;
        if (next.trim() === "") {
          block.push("",);
          i += 1;
          continue;
        }

        if (next.length - next.trimStart().length <= indent) { break; }
        block.push(next.trim(),);
        i += 1;
      }

      fields[flat] = (raw === "|" ? block.join("\n",) : block.filter((part,) => part !== "").join(" ",)).trim();
      continue;
    }

    const list = inlineList(raw,);
    if (list) { lists[flat] = list; }
    else if (raw !== "") { fields[flat] = unquote(raw,); }

    i += 1;
  }

  const body = source.slice(close + 4,).replace(/^\n/, "",);
  return { fields, lists, head: source.slice(0, source.length - body.length,), body, };
}
