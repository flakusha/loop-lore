// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Markdown-lite formatter for TUI transcript lines. Uses the `marked` lexer
 * (already a dependency) and emits blessed-style tags, escaping every text
 * chunk through `escapeMarkup` so model output can never inject tags or ANSI.
 */
import { marked, type Token, type Tokens, } from "marked";
import { escapeMarkup, } from "../markup";

/** Bound pathological input so formatting stays linear and predictable. */
const MAX_MARKDOWN_CHARS = 64 * 1024;
const MAX_TOKENS = 2000;
const MAX_DEPTH = 6;

function childTokens(token: Token,): Token[] {
  if ("tokens" in token && Array.isArray(token.tokens,)) { return token.tokens as Token[]; }
  return [];
}

function textOf(token: Token,): string {
  if ("text" in token && typeof token.text === "string") { return token.text; }
  if ("raw" in token && typeof token.raw === "string") { return token.raw; }
  return "";
}

function countTokens(tokens: readonly Token[],): number {
  let total = 0;
  for (const token of tokens) {
    if (++total > MAX_TOKENS) { return total; }
    if (token.type === "list") {
      for (const item of token.items) {
        total += countTokens(item.tokens,);
        if (total > MAX_TOKENS) { return total; }
      }
    } else {
      total += countTokens(childTokens(token,),);
      if (total > MAX_TOKENS) { return total; }
    }
  }

  return total;
}

function pushLines(lines: string[], text: string,): void {
  lines.push(...text.split("\n",),);
}

/** Render inline markdown into one tagged string; every text chunk is escaped. */
function renderInline(tokens: readonly Token[], depth: number,): string {
  if (depth > MAX_DEPTH) { return ""; }
  let out = "";
  for (const token of tokens) {
    switch (token.type) {
      case "text":
        out += token.tokens?.length
          ? renderInline(token.tokens, depth + 1,)
          : escapeMarkup(token.text,);

        break;
      case "strong":
        out += `{bold}${renderInline(childTokens(token,), depth + 1,)}{/bold}`;
        break;
      case "em":
        out += `{italic}${renderInline(childTokens(token,), depth + 1,)}{/italic}`;
        break;
      case "del":
        out += `{gray-fg}${renderInline(childTokens(token,), depth + 1,)}{/gray-fg}`;
        break;
      case "codespan":
        out += `{magenta-fg}${escapeMarkup(token.text,)}{/magenta-fg}`;
        break;
      case "escape":
        out += escapeMarkup(token.text,);
        break;
      case "br":
        out += "\n";
        break;
      case "link":
      case "image":
        // Show link/image text only: never auto-open or emit HTML/URLs.
        out += renderInline(childTokens(token,), depth + 1,) || escapeMarkup(token.text,);
        break;
      default:
        out += escapeMarkup(textOf(token,),);
        break;
    }
  }

  return out;
}

/** Render block tokens into tagged lines. */
function renderBlocks(tokens: readonly Token[], depth: number, lines: string[],): void {
  if (depth > MAX_DEPTH) { return; }
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "paragraph":
        pushLines(lines, renderInline(childTokens(token,), depth + 1,),);
        break;
      case "heading": {
        const marks = "#".repeat(Math.min(6, Math.max(1, token.depth,),),);
        pushLines(
          lines,
          `{bold}{cyan-fg}${marks} ${renderInline(childTokens(token,), depth + 1,)}{/cyan-fg}{/bold}`,
        );

        break;
      }

      case "code": {
        const lang = token.lang ? ` ${escapeMarkup(token.lang,)}` : "";
        lines.push(`{gray-fg}\`\`\`${lang}{/gray-fg}`,);
        for (const line of token.text.replace(/\r\n/g, "\n",).split("\n",)) {
          lines.push(`{gray-fg}${escapeMarkup(line,)}{/gray-fg}`,);
        }

        lines.push("{gray-fg}```{/gray-fg}",);
        break;
      }

      case "list": {
        // marked's Token union includes Generic, whose `items` is untyped.
        const list = token as Tokens.List;
        const start = typeof list.start === "number" ? list.start : 1;
        list.items.forEach((item, index,) => {
          const marker = list.ordered
            ? `${start + index}. `
            : item.task
            ? `- [${item.checked ? "x" : " "}] `
            : "- ";

          const indent = " ".repeat(marker.length,);
          const itemLines = renderInline(
            item.tokens.filter((child: Token,) => child.type !== "list"),
            depth + 2,
          ).split("\n",);

          lines.push(marker + itemLines[0],);
          for (const rest of itemLines.slice(1,)) { lines.push(indent + rest,); }
          renderBlocks(item.tokens.filter((child: Token,) => child.type === "list"), depth + 1, lines,);
        },);

        break;
      }

      case "blockquote": {
        const start = lines.length;
        renderBlocks(childTokens(token,), depth + 1, lines,);
        for (let i = start; i < lines.length; i++) {
          lines[i] = `{gray-fg}>{/gray-fg} ${lines[i]}`;
        }

        break;
      }

      case "hr":
        lines.push("---",);
        break;
      default:
        // HTML, tables and unknown tokens degrade to escaped literal text.
        pushLines(lines, escapeMarkup(textOf(token,),),);
        break;
    }
  }
}

/**
 * Format markdown as blessed-tagged TUI lines.
 * @param text - untrusted chat message text
 * @returns tagged lines joined by `\n`, or escaped plain text when over limits
 */
export function formatMarkdown(text: string,): string {
  if (!text) { return ""; }
  if (text.length > MAX_MARKDOWN_CHARS) { return escapeMarkup(text,); }
  let tokens: Token[];
  try {
    tokens = marked.lexer(text,);
  } catch {
    return escapeMarkup(text,);
  }

  if (countTokens(tokens,) > MAX_TOKENS) { return escapeMarkup(text,); }
  const lines: string[] = [];
  renderBlocks(tokens, 0, lines,);
  return lines.join("\n",);
}
