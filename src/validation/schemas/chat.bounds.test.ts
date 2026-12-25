// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds regression tests for the chat-config envelope (`ChatUpdateBody`):
 * quick-reply buttons and the autonomy override record.
 */
import { describe, expect, test, } from "bun:test";
import type { TSchema, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import {
  ChatAutoTranslateBody,
  ChatCreateBody,
  ChatMarkReadBody,
  ChatMigrateBody,
  ChatRenameBody,
  ChatSetupTemplateCreateBody,
  ChatSetupTemplateSchema,
  ChatSetupTemplateUpdateBody,
  ChatUpdateBody,
} from "./chat";

/**
 * Quick-reply rows: `count` rows of the given label and command lengths.
 * @param count
 * @param labelLength
 * @param commandLength
 */
function replies(
  count: number,
  labelLength = 1,
  commandLength = 1,
): { label: string; command: string }[] {
  return Array.from({ length: count, }, () => ({
    label: "l".repeat(labelLength,),
    command: "c".repeat(commandLength,),
  }),);
}

/**
 * @param count
 */
function keyed(count: number,): Record<string, unknown> {
  return Object.fromEntries(
    Array.from({ length: count, }, (_, i,) => [`k${i}`, true,],),
  );
}

describe("ChatUpdateBody.quickReplies bounds", () => {
  test("accepts quick replies at the count and text caps", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(200, 255, 5000,), }),).toBe(true,);
  });

  test("accepts the blank row the settings modal saves, and null to clear", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: [{ label: "", command: "", },], }),).toBe(true,);
    expect(Value.Check(ChatUpdateBody, { quickReplies: null, }),).toBe(true,);
  });

  test("rejects more than 200 quick replies", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(201,), }),).toBe(false,);
  });

  test("rejects an oversized quick-reply label or command", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(1, 256,), }),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { quickReplies: replies(1, 1, 5001,), }),).toBe(false,);
  });

  test("rejects a non-string label or a missing command", () => {
    expect(Value.Check(ChatUpdateBody, { quickReplies: [{ label: 1, command: "c", },], }),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { quickReplies: [{ label: "l", },], }),).toBe(false,);
  });
});

describe("ChatUpdateBody.autonomyConfig bounds", () => {
  test("accepts autonomyConfig at the 256-property cap", () => {
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: keyed(256,), }),).toBe(true,);
  });

  test("rejects autonomyConfig above the property cap", () => {
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: keyed(257,), }),).toBe(false,);
  });

  test("rejects a non-object autonomyConfig", () => {
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: [], }),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: "{}", }),).toBe(false,);
    expect(Value.Check(ChatUpdateBody, { autonomyConfig: null, }),).toBe(false,);
  });
});

/**
 * Table-driven bounds for every user-supplied request field in chat.ts that
 * carries a maxLength. Each case runs the value at the cap (passes) and one
 * over the cap (fails with a 400-class TypeBox validation error).
 */
interface BoundCase {
  field: string;
  cap: number;
  schema: TSchema;
  /** Wraps the tested value into a valid request body. */
  build: (value: string) => unknown;
}

/** TypeBox error path for the case under test, e.g. "/purpose" or "/features/0". */
function errorPath(field: string,): string {
  const at = field.lastIndexOf(".",);
  const leaf = field.slice(at + 1,);
  return leaf.endsWith("[]",) ? `/${leaf.slice(0, -2,)}/0` : `/${leaf}`;
}

const CASES: BoundCase[] = [
  { field: "ChatCreateBody.purpose", cap: 128, schema: ChatCreateBody, build: (v,) => ({ name: "n", purpose: v, }) },
  { field: "ChatCreateBody.variant", cap: 128, schema: ChatCreateBody, build: (v,) => ({ name: "n", variant: v, }) },
  { field: "ChatCreateBody.templateId", cap: 128, schema: ChatCreateBody, build: (v,) => ({ name: "n", templateId: v, }) },
  { field: "ChatCreateBody.participantIds[]", cap: 255, schema: ChatCreateBody, build: (v,) => ({ name: "n", participantIds: [v,], }) },
  { field: "ChatCreateBody.memoryCarryIds[]", cap: 255, schema: ChatCreateBody, build: (v,) => ({ name: "n", memoryCarryIds: [v,], }) },
  { field: "ChatUpdateBody.promptTemplateId", cap: 128, schema: ChatUpdateBody, build: (v,) => ({ promptTemplateId: v, }) },
  { field: "ChatSetupTemplateSchema.id", cap: 255, schema: ChatSetupTemplateSchema, build: (v,) => ({ id: v, slug: "s", name: "n", }) },
  { field: "ChatSetupTemplateSchema.slug", cap: 128, schema: ChatSetupTemplateSchema, build: (v,) => ({ id: "i", slug: v, name: "n", }) },
  { field: "ChatSetupTemplateSchema.name", cap: 255, schema: ChatSetupTemplateSchema, build: (v,) => ({ id: "i", slug: "s", name: v, }) },
  { field: "ChatSetupTemplateSchema.description", cap: 5000, schema: ChatSetupTemplateSchema, build: (v,) => ({ id: "i", slug: "s", name: "n", description: v, }) },
  { field: "ChatSetupTemplateSchema.features[]", cap: 256, schema: ChatSetupTemplateSchema, build: (v,) => ({ id: "i", slug: "s", name: "n", features: [v,], }) },
  { field: "ChatSetupTemplateCreateBody.slug", cap: 128, schema: ChatSetupTemplateCreateBody, build: (v,) => ({ id: "i", slug: v, name: "n", }) },
  { field: "ChatSetupTemplateCreateBody.name", cap: 255, schema: ChatSetupTemplateCreateBody, build: (v,) => ({ slug: "s", name: v, }) },
  { field: "ChatSetupTemplateCreateBody.description", cap: 5000, schema: ChatSetupTemplateCreateBody, build: (v,) => ({ id: "i", slug: "s", name: "n", description: v, }) },
  { field: "ChatSetupTemplateCreateBody.features[]", cap: 256, schema: ChatSetupTemplateCreateBody, build: (v,) => ({ id: "i", slug: "s", name: "n", features: [v,], }) },
  { field: "ChatSetupTemplateUpdateBody.name", cap: 255, schema: ChatSetupTemplateUpdateBody, build: (v,) => ({ id: "i", slug: "s", name: v, }) },
  { field: "ChatSetupTemplateUpdateBody.description", cap: 5000, schema: ChatSetupTemplateUpdateBody, build: (v,) => ({ description: v, }) },
  { field: "ChatSetupTemplateUpdateBody.features[]", cap: 256, schema: ChatSetupTemplateUpdateBody, build: (v,) => ({ features: [v,], }) },
  { field: "ChatMigrateBody.templateId", cap: 128, schema: ChatMigrateBody, build: (v,) => ({ name: "n", templateId: v, }) },
  { field: "ChatRenameBody.name_source", cap: 128, schema: ChatRenameBody, build: (v,) => ({ name: "n", name_source: v, }) },
  { field: "ChatAutoTranslateBody.targetLang", cap: 64, schema: ChatAutoTranslateBody, build: (v,) => ({ targetLang: v, }) },
  { field: "ChatMarkReadBody.messageId", cap: 255, schema: ChatMarkReadBody, build: (v,) => ({ messageId: v, }) },
];

describe("chat.ts request field maxLength bounds", () => {
  for (const { field, cap, schema, build, } of CASES) {
    test(`${field} accepts ${cap} chars and rejects ${cap + 1}`, () => {
      expect(Value.Check(schema, build("a".repeat(cap,),),),).toBe(true,);
      const errors = [...Value.Errors(schema, build("a".repeat(cap + 1,),),),];
      expect(Value.Check(schema, build("a".repeat(cap + 1,),),),).toBe(false,);
      expect(errors.map((error,) => error.path,),).toContain(errorPath(field,),);
    });
  }
});
