// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for src/generation/generate-route/prompt-limits.ts — the size caps
 * on an explicit prompt array.
 *
 * The prompt array bypasses the assembler (and with it the token budget), so
 * these caps are the only thing standing between a request body and a
 * provider call. They are pinned here directly: too many messages, one
 * oversized message, and an oversized payload in total must all be rejected.
 */
import { describe, expect, test, } from "bun:test";
import {
  MAX_PROMPT_MESSAGE_CHARS,
  MAX_PROMPT_MESSAGES,
  MAX_PROMPT_TOTAL_CHARS,
  validatePromptArray,
} from "./prompt-limits";

describe("validatePromptArray", () => {
  test("accepts a prompt within the caps", () => {
    expect(validatePromptArray([{ role: "user", content: "Hi", },],),).toBeNull();
  });

  test("accepts an empty prompt", () => {
    expect(validatePromptArray([],),).toBeNull();
  });

  test("rejects more messages than the cap", () => {
    const prompt = Array.from({ length: MAX_PROMPT_MESSAGES + 1, }, () => ({ role: "user", content: "Hi", }),);

    expect(validatePromptArray(prompt,),).toContain("prompt must have at most",);
  });

  test("rejects one oversized message", () => {
    const prompt = [{ role: "user", content: "x".repeat(MAX_PROMPT_MESSAGE_CHARS + 1,), },];

    expect(validatePromptArray(prompt,),).toContain("content must be at most",);
  });

  test("rejects a prompt that is oversized in total", () => {
    // Seven messages at the per-message cap exceed the total budget.
    const prompt = Array.from({ length: 7, }, () => ({
      role: "user",
      content: "x".repeat(MAX_PROMPT_MESSAGE_CHARS,),
    }),);

    expect(validatePromptArray(prompt,),).toContain("in total",);
  });

  test("counts inline image payloads toward the total budget", () => {
    const prompt = [{
      role: "user",
      content: "Hi",
      images: [{ mediaType: "image/png", base64: "x".repeat(MAX_PROMPT_TOTAL_CHARS,), },],
    },];

    expect(validatePromptArray(prompt,),).toContain("in total",);
  });

  test("rejects a message whose content is not a string", () => {
    expect(validatePromptArray([{ role: "user", content: 42, },],),).toContain("content must be a string",);
  });

  test("rejects a message that is not an object", () => {
    expect(validatePromptArray(["not a message",],),).toContain("must be objects",);
  });

  test("rejects an image payload that is not base64", () => {
    const prompt = [{ role: "user", content: "Hi", images: [{ mediaType: "image/png", base64: 7, },], },];

    expect(validatePromptArray(prompt,),).toContain("base64 string",);
  });
});
