// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Config-driven token budgets for the pure memory modules.
 *
 * These modules used to hardcode a 1024-token cap. The fallback now comes
 * from the prompt config defaults (`PROMPT_DEFAULTS.memoryTokenBudget`), so
 * the budget a caller configures decides how many tokens memories may use.
 *
 * Resource contract: no DB, no process globals (never `setTestDatabase`, never
 * mutates `PROMPT_DEFAULTS`) — order-independent and parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { join, } from "node:path";
import { estimateTokens, } from "../chat/token-utils";
import { PROMPT_DEFAULTS, } from "../config/sections/prompt";
import { selectWithinBudget, } from "./budget";
import { provisionMemories, } from "./provision";
import type { ProvisionContext, } from "./provision";
import type { MemoryEntry, } from "./types";

// TODO(env): bun-only — `bun:test` is Bun's test-runner API; add a node shim
// (node:test) when a node test target lands.

/** 400 chars ≈ 100 tokens. */
const HUNDRED_TOKENS = "x".repeat(400,);

/** Tokens one fixture memory costs. */
const MEMORY_TOKENS = estimateTokens(HUNDRED_TOKENS,);

/**
 * @param id - memory id
 * @param importance - importance; higher survives a tighter budget
 */
function mem(id: string, importance: number,): MemoryEntry {
  return {
    id,
    actorId: "char-1",
    content: HUNDRED_TOKENS,
    memoryType: "episodic",
    confidence: 0.9,
    importance,
    keywords: [],
    pinned: false,
    scope: "character",
    privacy: "shared",
    shareability: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

/** Provision context that accepts every memory below. */
const PROVISION_CTX: ProvisionContext = {
  viewerId: "char-1",
  ownerId: "char-1",
  chatId: "chat-1",
  worldId: null,
  participantIds: [],
};

/**
 * Memory modules (excluding tests) plus the route that resolves a memory
 * budget - derived from the filesystem, so a new module cannot slip past.
 */
const BUDGET_SOURCES = [
  ...readdirSync(__dirname, { recursive: true, },)
    .map((entry,) => String(entry,))
    .filter((entry,) => entry.endsWith(".ts",) && !entry.endsWith(".test.ts",))
    .map((entry,) => join(__dirname, entry,)),
  join(__dirname, "..", "routes", "actor-memories.ts",),
];

/**
 * @param source - file source
 * @returns the source without comments
 */
function stripComments(source: string,): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "",).replace(/\/\/.*$/gm, "",);
}

/** A numeric memory token budget assigned in code - a hardcoded cap. */
const HARD_CODED_BUDGET =
  /\b(?:DEFAULT_MAX_TOKENS|maxTokens|max_tokens|expandMaxTokens|MAX_TOKENS)\b\s*(?:=|:\s*|\?\?)\s*\d+/;

/** A memory token budget default declared in code. */
const DECLARED_BUDGET = /\b(?:maxTokens|max_tokens|expandMaxTokens)\b\s*=\s*(?!\d)/;

describe("memory token budgets follow the prompt config", () => {
  const items = Array.from({ length: 12, }, (_, i,) => mem(`m${i}`, 12 - i,),);

  it("selectWithinBudget honours the configured budget", () => {
    expect(selectWithinBudget(items, { maxTokens: 400, },),).toHaveLength(4,);
  });

  it("selectWithinBudget falls back to the config default budget", () => {
    const cap = PROMPT_DEFAULTS.memoryTokenBudget;
    const admitted = Math.min(items.length, Math.floor(cap / MEMORY_TOKENS,),);
    expect(selectWithinBudget(items, {},),).toHaveLength(admitted,);
  });

  it("provisionMemories honours the configured budget", () => {
    const result = provisionMemories(items, PROVISION_CTX, 400,);
    expect(result.accepted,).toHaveLength(4,);
    expect(result.rejected.filter((r,) => r.reason === "budget_exceeded"),).toHaveLength(8,);
  });

  it("provisionMemories falls back to the config default budget", () => {
    const cap = PROMPT_DEFAULTS.memoryTokenBudget;
    const admitted = Math.min(items.length, Math.floor(cap / MEMORY_TOKENS,),);
    expect(provisionMemories(items, PROVISION_CTX,).accepted,).toHaveLength(admitted,);
  });
});

describe("no hardcoded memory token budget", () => {
  it("every memory budget source takes its cap from the prompt config", () => {
    for (const file of BUDGET_SOURCES) {
      const source = stripComments(readFileSync(file, "utf8",),);
      const declared = DECLARED_BUDGET.test(source,);
      const relative = file.slice(__dirname.length + 1,);
      expect({
        file: relative,
        hardcoded: HARD_CODED_BUDGET.test(source,),
        fromConfig: !declared || source.includes("PROMPT_DEFAULTS.memoryTokenBudget",) ||
          source.includes("resolveSectionBudget",),
      },).toEqual({ file: relative, hardcoded: false, fromConfig: true, },);
    }
  });
});
