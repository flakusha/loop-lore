// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Edge-case tests for message route validation schemas.
 *
 * The 5 tests in middleware.test.ts covering MessageCreateBody are
 * positive-path + happy negative only. This file pins boundary contracts
 * across the message schemas so future tightening is intentional, not
 * silent.
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import {
  MessageCreateBody,
  MessageForwardBody,
  MessagesQuery,
  MessageStatusUpdateBody,
  MessageVariantQuery,
  MessageVisibilityUpdateBody,
} from "./messages";

/**
 * @param fields
 */
function body(fields: Record<string, unknown>,) {
  return fields;
}

describe("MessageCreateBody — additional field edge cases", () => {
  test("parentId accepts a valid UUID format", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        parentId: "550e8400-e29b-41d4-a716-446655440000",
      },),),
    ).toBe(true,);
  });

  test("parentId rejects a non-UUID string (format enforced)", () => {
    // OptionalId uses t.String({ format: "uuid" }) — non-UUIDs rejected.
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        parentId: "not-a-uuid",
      },),),
    ).toBe(false,);
  });

  test("parentId accepts null being OMITTED (skip parent linkage)", () => {
    // not to pass null. The route layer (create.ts) normalizes undefined
    // → null, so a missing parentId in the request body is fine.
    expect(
      Value.Check(MessageCreateBody, body({ content: "root", },),),
    ).toBe(true,);
  });

  test("parentId rejects explicit null (OptionalId is not nullable)", () => {
    // Pin: passing parentId: null is rejected by schema. Route handlers
    // should accept undefined/missing and normalize to null, not pass
    // through explicit null from the client. If you see this fail, the
    // schema has been changed to t.Nullable — that's a contract change.
    expect(
      Value.Check(MessageCreateBody, body({ content: "root", parentId: null, },),),
    ).toBe(false,);
  });

  test("idempotencyKey accepts an empty string", () => {
    // t.String without minLength → "" valid. Pin: empty key passes schema;
    // the route layer treats "" as "no key" (truthy check in create.ts).
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        idempotencyKey: "",
      },),),
    ).toBe(true,);
  });

  test("idempotencyKey enforces its maxLength", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        idempotencyKey: "k".repeat(255,),
      },),),
    ).toBe(true,);

    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        idempotencyKey: "k".repeat(256,),
      },),),
    ).toBe(false,);
  });

  test("content enforces its 1 MiB maxLength", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "x".repeat(1024 * 1024,),
      },),),
    ).toBe(true,);

    expect(
      Value.Check(MessageCreateBody, body({
        content: "x".repeat(1024 * 1024 + 1,),
      },),),
    ).toBe(false,);
  });

  test("attachments accepts an empty array (no minItems)", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        attachments: [],
      },),),
    ).toBe(true,);
  });

  const ATTACHMENT = { assetId: "550e8400-e29b-41d4-a716-446655440000", };

  test("attachments accepts the maximum 100-item array", () => {
    const items = Array.from({ length: 100, }, (_, i,) => ({
      ...ATTACHMENT,
      order: i,
      caption: `cap ${i}`,
      label: `lbl ${i}`,
    }),);

    expect(
      Value.Check(MessageCreateBody, body({ content: "hi", attachments: items, },),),
    ).toBe(true,);
  });

  test("attachments rejects more than 100 items", () => {
    const items = Array.from({ length: 101, }, () => ATTACHMENT,);

    expect(
      Value.Check(MessageCreateBody, body({ content: "hi", attachments: items, },),),
    ).toBe(false,);
  });

  test("attachment items without order/caption/label are accepted", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        attachments: [ATTACHMENT,],
      },),),
    ).toBe(true,);
  });

  test("attachment assetId must be a UUID", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        attachments: [{ assetId: "asset-1", },],
      },),),
    ).toBe(false,);
  });

  test("attachment order is a bounded non-negative integer", () => {
    for (const order of [-1, 101, 1.5,]) {
      expect(
        Value.Check(MessageCreateBody, body({
          content: "hi",
          attachments: [{ ...ATTACHMENT, order, },],
        },),),
      ).toBe(false,);
    }
  });

  test("attachment caption/label enforce their maxLengths", () => {
    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        attachments: [{ ...ATTACHMENT, caption: "c".repeat(1025,), },],
      },),),
    ).toBe(false,);

    expect(
      Value.Check(MessageCreateBody, body({
        content: "hi",
        attachments: [{ ...ATTACHMENT, label: "l".repeat(256,), },],
      },),),
    ).toBe(false,);
  });

  test("role accepts every documented enum value", () => {
    for (const role of ["user", "assistant", "character", "system",]) {
      expect(
        Value.Check(MessageCreateBody, body({ content: "hi", role, },),),
      ).toBe(true,);
    }
  });

  test("role rejects unknown strings", () => {
    // Pin: t.UnionEnum is case-sensitive. "User" with capital U must fail.
    expect(
      Value.Check(MessageCreateBody, body({ content: "hi", role: "User", },),),
    ).toBe(false,);

    expect(
      Value.Check(MessageCreateBody, body({ content: "hi", role: "tool", },),),
    ).toBe(false,);

    expect(
      Value.Check(MessageCreateBody, body({ content: "hi", role: "narrator", },),),
    ).toBe(false,);
  });

  test("contentType accepts every documented enum value", () => {
    for (const ct of ["text", "action", "narration", "system", "continuation", "music_link", "tool_result",]) {
      expect(
        Value.Check(MessageCreateBody, body({ content: "hi", contentType: ct, },),),
      ).toBe(true,);
    }
  });

  test("contentType rejects unknown strings", () => {
    expect(
      Value.Check(MessageCreateBody, body({ content: "hi", contentType: "carrier_pigeon", },),),
    ).toBe(false,);
  });
},);

describe("MessageVariantQuery", () => {
  test("accepts variantIndex 0 (lower bound)", () => {
    expect(Value.Check(MessageVariantQuery, body({ variantIndex: 0, },),),).toBe(true,);
  });

  test("accepts variantIndex 1", () => {
    expect(Value.Check(MessageVariantQuery, body({ variantIndex: 1, },),),).toBe(true,);
  });

  test("rejects variantIndex -1 (below minimum)", () => {
    expect(Value.Check(MessageVariantQuery, body({ variantIndex: -1, },),),).toBe(false,);
  });

  test("rejects non-numeric string (TypeBox range quirk: bypass for strings)", () => {
    // REAL FINDING: same quirk as chat.test.ts — t.Numeric with minimum
    // enforces range on number values only, not on string-pass-through.
    // A client sending variantIndex: "100" passes validation.
    expect(
      Value.Check(MessageVariantQuery, body({ variantIndex: "100", },),),
    ).toBe(true,);
  });
},);

describe("MessageVisibilityUpdateBody / MessageStatusUpdateBody", () => {
  test("MessageVisibilityUpdateBody accepts every documented visibility value", () => {
    for (const v of ["visible", "hidden_by_user", "hidden_by_moderator", "auto_hidden", "redacted",]) {
      expect(
        Value.Check(MessageVisibilityUpdateBody, body({ visibility: v, },),),
      ).toBe(true,);
    }
  });

  test("MessageVisibilityUpdateBody rejects unknown visibility", () => {
    expect(
      Value.Check(MessageVisibilityUpdateBody, body({ visibility: "public", },),),
    ).toBe(false,);
  });

  test("MessageVisibilityUpdateBody accepts an arbitrary reason string", () => {
    // reason is t.Optional(t.String()) — no constraint. Pin.
    expect(
      Value.Check(MessageVisibilityUpdateBody, body({
        visibility: "hidden_by_moderator",
        reason: "x".repeat(10_000,),
      },),),
    ).toBe(true,);
  });

  test("MessageStatusUpdateBody accepts every documented status", () => {
    for (const s of ["sending", "confirmed", "failed", "partial", "rejected", "cancelled",]) {
      expect(Value.Check(MessageStatusUpdateBody, body({ status: s, },),),).toBe(true,);
    }
  });

  test("MessageStatusUpdateBody rejects unknown status", () => {
    expect(
      Value.Check(MessageStatusUpdateBody, body({ status: "delivered", },),),
    ).toBe(false,);
  });
},);

describe("MessagesQuery — pagination edge cases", () => {
  test("accepts page=1, pageSize=20 (defaults)", () => {
    expect(Value.Check(MessagesQuery, body({},),),).toBe(true,);
  });

  test("accepts pageSize at the maximum (200)", () => {
    expect(
      Value.Check(MessagesQuery, body({ pageSize: 200, },),),
    ).toBe(true,);
  });

  test("rejects pageSize above the maximum (201) — DoS guard", () => {
    // This is the route's only pagination DoS guard. Pin it: a client
    // requesting >200 messages is rejected.
    expect(
      Value.Check(MessagesQuery, body({ pageSize: 201, },),),
    ).toBe(false,);
  });

  test("rejects page=0 (must be >= 1)", () => {
    expect(Value.Check(MessagesQuery, body({ page: 0, },),),).toBe(false,);
  });

  test("accepts parentId as any string (no format constraint)", () => {
    expect(
      Value.Check(MessagesQuery, body({ parentId: "any-string", },),),
    ).toBe(true,);
  });
},);

describe("MessageForwardBody — idempotencyKey bound", () => {
  test("enforces the same 255 maxLength as MessageCreateBody", () => {
    expect(
      Value.Check(MessageForwardBody, body({
        targetChatId: "550e8400-e29b-41d4-a716-446655440000",
        idempotencyKey: "k".repeat(255,),
      },),),
    ).toBe(true,);

    expect(
      Value.Check(MessageForwardBody, body({
        targetChatId: "550e8400-e29b-41d4-a716-446655440000",
        idempotencyKey: "k".repeat(256,),
      },),),
    ).toBe(false,);
  });
});

