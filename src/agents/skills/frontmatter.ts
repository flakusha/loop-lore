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
 * Parse YAML frontmatter and its body. Malformed or absent frontmatter yields
 * empty metadata rather than throwing; callers validate required fields.
 * @param text - whole markdown file
 * @returns parsed fields, lists and body
 */
export function parseFrontmatter(text: string,): Frontmatter {
  const source = text.replace(/\r\n/g, "\n",);
  const empty: Frontmatter = { fields: {}, lists: {}, head: "", body: source, };
  if (!source.startsWith("---\n",)) { return empty; }

  const close = source.indexOf("\n---", 4,);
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
