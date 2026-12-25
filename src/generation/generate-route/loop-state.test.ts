// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Focused tests for the shared tool-loop state initializer. Pure data, no DB,
 * timers or ports — deterministic and parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import type { GenerationMessage, } from "../types";
import { createToolLoopState, } from "./loop-state";

describe("createToolLoopState", () => {
  it("starts from the supplied messages with empty accumulators", () => {
    const messages: GenerationMessage[] = [{ role: "user", content: "hi", },];
    const state = createToolLoopState(messages,);
    expect(state.currentMessages,).toBe(messages,);
    expect(state.finalResponse,).toBeNull();
    expect(state.allToolResults,).toEqual([],);
  });

  it("does not share accumulators between turns", () => {
    const first = createToolLoopState([],);
    const second = createToolLoopState([],);
    first.allToolResults.push({ role: "assistant", content: "x", },);
    expect(second.allToolResults,).toEqual([],);
  });
});
