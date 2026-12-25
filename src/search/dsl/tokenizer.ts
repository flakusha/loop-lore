// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Query tokenizer: whitespace-delimited clauses of bare/quoted segments.
 */

/** One token segment: a bare run or an unescaped quoted string. */
interface Segment {
  text: string;
  quoted: boolean;
}

/** One whitespace-delimited clause. */
interface Token {
  negated: boolean;
  segments: Segment[];
}

/**
 * Split `q` into clauses of bare/quoted segments. Adjacent segments with no
 * whitespace between them join one value (`type:"my video"`). Returns null when
 * a quote is never closed — the caller then falls back to the plain path.
 * @param q - raw query text
 * @returns tokens, or null when a quote is unterminated
 */
export function tokenize(q: string,): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < q.length) {
    if (/\s/.test(q.charAt(i,),)) {
      i += 1;
      continue;
    }

    const segments: Segment[] = [];
    while (i < q.length && !/\s/.test(q.charAt(i,),)) {
      if (q.charAt(i,) !== '"') {
        let text = "";
        while (i < q.length && !/\s/.test(q.charAt(i,),) && q.charAt(i,) !== '"') {
          text += q.charAt(i,);
          i += 1;
        }

        segments.push({ text, quoted: false, },);
        continue;
      }

      i += 1;
      let text = "";
      let closed = false;
      while (i < q.length) {
        const ch = q.charAt(i,);
        const next = q.charAt(i + 1,);
        // Escapes exist inside quotes only; a backslash elsewhere stays literal.
        if (ch === "\\" && (next === '"' || next === "\\")) {
          text += next;
          i += 2;
          continue;
        }

        if (ch === '"') {
          closed = true;
          i += 1;
          break;
        }

        text += ch;
        i += 1;
      }

      if (!closed) { return null; }
      segments.push({ text, quoted: true, },);
    }

    const head = segments[0];
    let negated = false;
    if (head && !head.quoted && head.text.startsWith("-",)) {
      negated = true;
      const rest = head.text.slice(1,);
      if (rest.length === 0) { segments.shift(); }
      else { head.text = rest; }
    }

    tokens.push({ negated, segments, },);
  }

  return tokens;
}
