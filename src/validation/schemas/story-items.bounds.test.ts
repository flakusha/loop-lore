// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds tests for the story-item request bodies: the item `description`
 * input is capped at ITEM_DESCRIPTION_MAX_LENGTH on the definition
 * create/update bodies (and the create_item tool parameter, covered in
 * src/generation/tools/create-item.test.ts).
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import {
  ITEM_DESCRIPTION_MAX_LENGTH,
  ItemDescription,
  StoryItemDefinitionCreateBody,
  StoryItemDefinitionUpdateBody,
} from "./story-items";

/**
 * Fixed-length probe string shared by the cap / cap+1 assertions below.
 * @param length
 */
function str(length: number,): string {
  return "x".repeat(length,);
}

describe("ITEM_DESCRIPTION_MAX_LENGTH", () => {
  test("is the operator-decided 1000-character cap", () => {
    expect(ITEM_DESCRIPTION_MAX_LENGTH,).toBe(1000,);
  });
});

describe("StoryItemDefinitionCreateBody bounds", () => {
  test("accepts a description of exactly the cap", () => {
    const body = { name: "Sword", description: str(ITEM_DESCRIPTION_MAX_LENGTH,), };
    expect(Value.Check(StoryItemDefinitionCreateBody, body,),).toBe(true,);
  });

  test("rejects a description over the cap", () => {
    const body = { name: "Sword", description: str(ITEM_DESCRIPTION_MAX_LENGTH + 1,), };
    expect(Value.Check(StoryItemDefinitionCreateBody, body,),).toBe(false,);
  });

  test("rejects a missing or empty name", () => {
    expect(Value.Check(StoryItemDefinitionCreateBody, { description: "d", },),).toBe(false,);
    expect(Value.Check(StoryItemDefinitionCreateBody, { name: "", },),).toBe(false,);
  });
});

describe("StoryItemDefinitionUpdateBody bounds", () => {
  test("accepts an optional description at the cap", () => {
    const body = { description: str(ITEM_DESCRIPTION_MAX_LENGTH,), };
    expect(Value.Check(StoryItemDefinitionUpdateBody, body,),).toBe(true,);
    expect(Value.Check(StoryItemDefinitionUpdateBody, {},),).toBe(true,);
  });

  test("rejects a description over the cap", () => {
    const body = { description: str(ITEM_DESCRIPTION_MAX_LENGTH + 1,), };
    expect(Value.Check(StoryItemDefinitionUpdateBody, body,),).toBe(false,);
  });
});

describe("ItemDescription", () => {
  test("accepts a description of exactly the cap and rejects over it", () => {
    expect(Value.Check(ItemDescription, str(ITEM_DESCRIPTION_MAX_LENGTH,),),).toBe(true,);
    expect(Value.Check(ItemDescription, str(ITEM_DESCRIPTION_MAX_LENGTH + 1,),),).toBe(false,);
    expect(Value.Check(ItemDescription, "",),).toBe(true,);
  });
});
