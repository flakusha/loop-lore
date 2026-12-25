// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  creationChatTitle,
  ENTITY_SPEC_DESCRIPTORS,
  findEntitySpec,
  firstSeedLine,
} from "./entity-spec-kinds";

describe("findEntitySpec", () => {
  test("resolves a known kind to its descriptor", () => {
    expect(findEntitySpec("character",),).toEqual({
      kind: "character",
      workflowId: "entity-character",
      chatTitlePrefix: "Character creation",
    },);

    expect(findEntitySpec("item",)?.workflowId,).toBe("entity-item",);
  });

  test("unknown kinds resolve to undefined", () => {
    expect(findEntitySpec("dragon",),).toBeUndefined();
    expect(findEntitySpec("",),).toBeUndefined();
  });

  test("prototype keys are not mistaken for kinds", () => {
    // A plain record lookup would find Object.prototype members; the
    // hasOwn guard keeps untrusted kind strings from resolving to them.
    expect(findEntitySpec("constructor",),).toBeUndefined();
    expect(findEntitySpec("toString",),).toBeUndefined();
    expect(findEntitySpec("hasOwnProperty",),).toBeUndefined();
  });
});

describe("firstSeedLine", () => {
  test("returns the first non-empty trimmed line", () => {
    expect(firstSeedLine("  \n\n  Alice \nBob",),).toBe("Alice",);
    expect(firstSeedLine("Alice",),).toBe("Alice",);
  });

  test("blank seeds yield an empty string", () => {
    expect(firstSeedLine("",),).toBe("",);
    expect(firstSeedLine("   \n\t\n",),).toBe("",);
  });
});

describe("creationChatTitle", () => {
  test("prefixes the first seed line as the entity name", () => {
    const descriptor = ENTITY_SPEC_DESCRIPTORS.location;
    expect(creationChatTitle(descriptor, "Dark Forest\ndeep woods",),).toBe(
      "Location creation: Dark Forest",
    );
  });

  test("blank seeds fall back to (unnamed)", () => {
    const descriptor = ENTITY_SPEC_DESCRIPTORS.world;
    expect(creationChatTitle(descriptor, "  \n",),).toBe("World creation: (unnamed)",);
  });
});
