// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for /search — the omni-search deep-link command.
 *
 * The load-bearing contract is that the handler is a pure link builder: it
 * answers without touching the database (a throwing `db` proxy proves it) and
 * returns `handled: true`, which is what stops the dispatcher from flowing the
 * message on to the LLM.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { CommandContext, CommandHandler, } from "./registry";
import { getCommand, listCommands, } from "./registry";

// Side-effect import: the handler registers itself on module load.
import "./search";

function mustGet(name: string,): CommandHandler {
  const handler = getCommand(name,);
  if (!handler) { throw new Error(`command not registered: ${name}`,); }
  return handler;
}

const search = mustGet("search",);

/** A db handle that fails the test if the handler reads any property. */
const explodingDb = new Proxy({}, {
  get(_target, prop,) {
    throw new Error(`handler touched the database (${String(prop,)})`,);
  },
},) as unknown as Kysely<DB>;

const ctx = (overrides?: Partial<CommandContext>,): CommandContext => ({
  chatId: "chat-1",
  db: explodingDb,
  userId: "user-1",
  ...overrides,
});

describe("/search command", () => {
  test("is advertised by the command registry", () => {
    expect(listCommands(),).toContain("search",);
  });

  test("empty args return usage and no link", async () => {
    const result = await search([], ctx(),);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toBe("Usage: /search [in:everywhere|chats|messages|assets|characters] <query>",);
  });

  test("whitespace-only args return usage", async () => {
    const result = await search(["  ",], ctx(),);
    expect(result.systemMessage,).toContain("Usage: /search",);
  });

  test("a query returns the search-page deep link with the default surface", async () => {
    const result = await search(["ruined", "keep",], ctx(),);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toBe(
      "**Search:** [open results](/views/search?q=ruined%20keep&in=everywhere&chatId=chat-1)",
    );
  });

  test("an in: token prefills the surface and stays out of the query", async () => {
    const result = await search(["in:assets", "castle",], ctx(),);
    expect(result.systemMessage,).toContain("/views/search?q=castle&in=assets",);
  });

  test("an unknown in: value stays in the query as plain text", async () => {
    const result = await search(["in:bogus", "castle",], ctx(),);
    expect(result.systemMessage,).toContain("q=in%3Abogus%20castle&in=everywhere",);
  });

  test("omits chatId when the context has none", async () => {
    const result = await search(["castle",], ctx({ chatId: "", },),);
    expect(result.systemMessage,).toBe("**Search:** [open results](/views/search?q=castle&in=everywhere)",);
  });

  test("never touches the database and never emits a frontend action", async () => {
    const raw = search(["castle",], ctx(),);
    // A promise would mean async work; a plain object proves the handler ran
    // to completion with the exploding db proxy untouched.
    expect(raw,).not.toBeInstanceOf(Promise,);
    const result = await raw;
    expect(result.handled,).toBe(true,);
    expect(result.action,).toBeUndefined();
    expect(result.actionPayload,).toBeUndefined();
  });

  test("consumes only the first in: token", async () => {
    const everywhereFirst = await search(["in:everywhere", "in:assets", "foo",], ctx(),);
    expect(everywhereFirst.systemMessage,).toContain("q=in%3Aassets%20foo&in=everywhere",);

    const assetsFirst = await search(["in:assets", "in:chats", "foo",], ctx(),);
    expect(assetsFirst.systemMessage,).toContain("q=in%3Achats%20foo&in=assets",);
  });
});
