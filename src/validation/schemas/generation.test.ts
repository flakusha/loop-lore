// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Contract tests for the prompt-improve request schema: every shape the
 * route/handler pair accepts or rejects, plus the legacy 400 mapping.
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import {
  PROMPT_IMPROVE_LEVELS,
  PromptImproveBody,
  promptBodyError,
} from "./generation";

describe("PromptImproveBody", () => {
  test("accepts improve mode explicitly, implicitly, and with every level", () => {
    for (const level of PROMPT_IMPROVE_LEVELS) {
      expect(Value.Check(PromptImproveBody, { mode: "improve", level, text: "x", },),).toBe(true,);
      expect(Value.Check(PromptImproveBody, { level, text: "x", },),).toBe(true,);
    }
  });

  test("accepts analyze mode and ignores a level it does not use", () => {
    expect(Value.Check(PromptImproveBody, { mode: "analyze", text: "x", },),).toBe(true,);
    expect(Value.Check(PromptImproveBody, { mode: "analyze", level: "nonsense", text: "x", },),).toBe(true,);
    expect(Value.Check(PromptImproveBody, { mode: "analyze", level: 42, text: "x", },),).toBe(true,);
  });

  test("accepts an optional chatId", () => {
    expect(Value.Check(PromptImproveBody, { text: "x", chatId: "chat-1", },),).toBe(true,);
    expect(Value.Check(PromptImproveBody, { text: "x", chatId: "", },),).toBe(true,);
  });

  test("rejects missing, empty, blank, and non-string text", () => {
    expect(Value.Check(PromptImproveBody, {},),).toBe(false,);
    expect(Value.Check(PromptImproveBody, { text: "", },),).toBe(false,);
    expect(Value.Check(PromptImproveBody, { text: "   ", },),).toBe(false,);
    expect(Value.Check(PromptImproveBody, { text: 42, },),).toBe(false,);
  });

  test("rejects an unknown mode", () => {
    expect(Value.Check(PromptImproveBody, { mode: "transmogrify", text: "x", },),).toBe(false,);
  });

  test("rejects an unknown improve level", () => {
    expect(Value.Check(PromptImproveBody, { mode: "improve", level: "nonsense", text: "x", },),).toBe(false,);
  });

  test("rejects a non-string chatId", () => {
    expect(Value.Check(PromptImproveBody, { text: "x", chatId: 42, },),).toBe(false,);
  });
});

describe("promptBodyError", () => {
  test("returns null for accepted bodies", () => {
    expect(promptBodyError({ text: "x", },),).toBeNull();
    expect(promptBodyError({ mode: "analyze", level: "nonsense", text: "x", },),).toBeNull();
  });

  test("keeps the handler's legacy messages in check order", () => {
    expect(promptBodyError({},),).toEqual({ error: "Missing required field: text", status: 400, },);
    expect(promptBodyError({ text: "   ", },),).toEqual({ error: "Missing required field: text", status: 400, },);
    expect(promptBodyError({ mode: "transmogrify", text: "x", },),).toEqual({
      error: "Invalid mode; expected improve or analyze",
      status: 400,
    },);

    expect(promptBodyError({ mode: "improve", level: "nonsense", text: "x", },),).toEqual({
      error: `Invalid level; expected one of: ${PROMPT_IMPROVE_LEVELS.join(", ",)}`,
      status: 400,
    },);
  });
});