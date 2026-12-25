// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/search.ts
//
// /search — deep-link into the omni-search page.
//
// The handler never reads the database and never produces an LLM turn: it only
// builds the `/views/search?q=&in=&chatId=` URL the search page already
// consumes, so palette/TUI clients hydrating from `GET /api/v1/commands` get
// the same entry the web chat-slash interception navigates to.

import { type CommandResult, registerCommand, } from "./registry";

/**
 * Surfaces the `in:` token and the `in=` URL param accept: the four
 * omni-search response groups plus the `everywhere` default.
 */
const SURFACES: readonly string[] = ["everywhere", "chats", "messages", "assets", "characters",];

/** Surface used when the caller names none. */
const DEFAULT_SURFACE = "everywhere";

/** Shown when `/search` carries no query. */
const USAGE = "Usage: /search [in:everywhere|chats|messages|assets|characters] <query>";

/** A parsed `/search` invocation: target surface plus the remaining query. */
interface ParsedSearch {
  surface: string;
  query: string;
}

/**
 * Pull the first `in:<surface>` token out of the arguments.
 *
 * An unrecognized `in:` value is not a surface: it stays in the query text,
 * where the DSL parser treats an unknown field as plain text.
 * @param args - Raw command tokens.
 * @returns The target surface and the remaining query text.
 */
function parseSearch(args: string[],): ParsedSearch {
  let surface = DEFAULT_SURFACE;
  let consumed = false;
  const terms: string[] = [];
  for (const arg of args) {
    const token = arg.toLowerCase();
    const value = token.startsWith("in:",) ? token.slice(3,) : "";
    if (!consumed && value !== "" && SURFACES.includes(value,)) {
      surface = value;
      consumed = true;
      continue;
    }

    terms.push(arg,);
  }

  // Rejoining tokens drops quote grouping; the DSL reads the result as
  // implicit-AND terms, which is the documented v1 behavior anyway.
  return { surface, query: terms.join(" ",).trim(), };
}

registerCommand("search", (args, ctx,): CommandResult => {
  const { surface, query, } = parseSearch(args,);
  if (query === "") { return { systemMessage: USAGE, handled: true, }; }

  const url = `/views/search?q=${encodeURIComponent(query,)}&in=${surface}` +
    (ctx.chatId ? `&chatId=${encodeURIComponent(ctx.chatId,)}` : "");

  // Fixed link label: untrusted query text never lands in markdown.
  return { systemMessage: `**Search:** [open results](${url})`, handled: true, };
}, { capabilities: ["read-chat",], },);
