/**
 * Unit tests for the GM notes prompt section (`gmNotes`).
 *
 * Verifies whitenote + shadow-note injection into the assembled prompt:
 * - active whitenotes rendered with type/priority/scope
 * - expired whitenotes filtered out at assembly time
 * - unrevealed shadow notes rendered
 * - revealed shadow notes excluded
 * - no notes → empty section
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import {
  MessageRole,
  ShadowNoteStatus,
  ShadowNoteType,
  WhiteneoteType,
} from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { createTestDb, } from "../../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertMessages,
  insertShadowNotes,
  insertUsers,
  insertWhitenotes,
  insertWorlds,
} from "../../../test-utils/insert-helpers";
import {
  fetchUnrevealedShadowNotes,
  formatShadowSteering,
  gmNoteEntries,
  gmNotesSection,
} from "./gm-notes";

/**
 * @param db
 * @param chatId
 */
function makeCtx(db: Kysely<DB>, chatId: string, gmRole = true,) {
  return {
    db,
    actor: {
      id: "actor-1",
      display_name: "Test Actor",
      system_prompt: null,
      description: null,
      personality: null,
      scenario: null,
      post_history_instructions: null,
      mes_example: null,
      agent_role: null,
    },
    chat: {
      id: chatId,
      mode: "story",
      world_id: "world-1",
      current_location_id: null,
      gm_config: gmRole ? JSON.stringify({ assistantRole: "gm", },) : null,
    },
    params: { actorId: "actor-1", chatId, modelId: "test-model", },
    isStory: true,
    tokenBudget: 32_000,
  };
}

describe("gmNotesSection", () => {
  test("renders active whitenotes + unrevealed shadow notes", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", {
      id: "chat-1",
      world_id: "world-1",
      gm_config: JSON.stringify({ assistantRole: "gm", },),
    } as any,);

    await insertWhitenotes(
      db,
      "chat-1",
      WhiteneoteType.NarrativeDirection,
      "Focus on the mysterious door.",
      "2026-08-01T00:00:00Z",
      { priority: 8, scope: "scene", } as any,
    );

    await insertShadowNotes(db, "chat-1", ShadowNoteType.WorldSecret, "The king is a lich.", "2026-08-01T00:00:00Z",);

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1",),);
    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.role,).toBe("system",);
    const content = messages[0]!.content;
    expect(content,).toContain("Focus on the mysterious door",);
    expect(content,).toContain("narrative_direction",);
    expect(content,).toContain("priority 8",);
    expect(content,).toContain("The king is a lich.",);
    expect(content,).toContain("world_secret",);
  });

  test("labels message-scoped whitenotes and shadow triggers", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", {
      id: "chat-1",
      world_id: "world-1",
      gm_config: JSON.stringify({ assistantRole: "gm", },),
    } as any,);

    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const messageId = await insertMessages(
      db,
      "chat-1",
      "narrator-1",
      MessageRole.System,
      "The door creaks.",
    );

    await insertWhitenotes(
      db,
      "chat-1",
      WhiteneoteType.Tone,
      "Keep it eerie.",
      "2026-08-01T00:00:00Z",
      { priority: 7, message_id: messageId, },
    );

    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.Foreshadowing,
      "A storm gathers.",
      "2026-08-01T00:00:00Z",
      { trigger_condition: "when the party leaves the inn", },
    );

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1",),);
    const content = messages[0]!.content;
    expect(content,).toContain(`[message ${messageId}]`,);
    expect(content,).toContain("[trigger: when the party leaves the inn]",);
  });

  test("filters expired whitenotes at assembly time", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "chat-1", world_id: "world-1", } as any,);
    await insertWhitenotes(
      db,
      "chat-1",
      WhiteneoteType.Tone,
      "Keep it eerie.",
      "2026-07-01T00:00:00Z",
      { expires_at: "2026-07-02T00:00:00Z", },
    );

    await insertWhitenotes(
      db,
      "chat-1",
      WhiteneoteType.Tone,
      "Keep it hopeful.",
      "2026-08-01T00:00:00Z",
      { expires_at: "2099-01-01T00:00:00Z", },
    );

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1",),);
    const content = messages[0]?.content ?? "";
    expect(content,).not.toContain("Keep it eerie.",);
    expect(content,).toContain("Keep it hopeful.",);
  });

  test("excludes revealed shadow notes", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", {
      id: "chat-1",
      world_id: "world-1",
      gm_config: JSON.stringify({ assistantRole: "gm", },),
    } as any,);

    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.Foreshadowing,
      "Hidden one.",
      "2026-08-01T00:00:00Z",
      { status: ShadowNoteStatus.Revealed, } as any,
    );

    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.Foreshadowing,
      "Hidden two.",
      "2026-08-01T00:00:00Z",
      { status: ShadowNoteStatus.Hidden, } as any,
    );

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1",),);
    const content = messages[0]?.content ?? "";
    expect(content,).not.toContain("Hidden one.",);
    expect(content,).toContain("Hidden two.",);
  });

  test("does not render hidden (gm_only) shadow notes for non-GM chats", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "chat-1", world_id: "world-1", } as any,);
    await insertShadowNotes(db, "chat-1", ShadowNoteType.WorldSecret, "The king is a lich.", "2026-08-01T00:00:00Z", {
      visibility: "hidden" as never,
    },);

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1", false,),);
    expect(messages,).toHaveLength(0,);
  });

  test("renders user_visible (shared) shadow notes for non-GM chats but not hidden ones", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "chat-1", world_id: "world-1", } as any,);
    await insertShadowNotes(db, "chat-1", ShadowNoteType.WorldSecret, "Shared secret.", "2026-08-01T00:00:00Z", {
      visibility: "user_visible" as never,
    },);

    await insertShadowNotes(db, "chat-1", ShadowNoteType.WorldSecret, "GM only secret.", "2026-08-01T00:00:00Z", {
      visibility: "hidden" as never,
    },);

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1", false,),);
    const content = messages[0]?.content ?? "";
    expect(content,).toContain("Shared secret.",);
    expect(content,).not.toContain("GM only secret.",);

    const gmMessages = await gmNotesSection.build(makeCtx(db, "chat-1", true,),);
    const gmContent = gmMessages[0]?.content ?? "";
    expect(gmContent,).toContain("GM only secret.",);
  });

  test("returns empty when no notes exist (and other chats are isolated)", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "other-chat", } as any,);
    await insertWhitenotes(db, "other-chat", WhiteneoteType.Theme, "Belongs elsewhere.", "2026-08-01T00:00:00Z",);

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1",),);
    expect(messages,).toHaveLength(0,);
  });

  test("caps note volume at MAX_* limits", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "chat-1", world_id: "world-1", } as any,);
    for (let i = 0; i < 15; i++) {
      await insertWhitenotes(
        db,
        "chat-1",
        WhiteneoteType.Pacing,
        `Whitenote ${i}`,
        "2026-08-01T00:00:00Z",
        { priority: i, } as any,
      );
    }

    const messages = await gmNotesSection.build(makeCtx(db, "chat-1",),);
    const content = messages[0]!.content;
    expect(content.match(/Whitenote \d+/g,),).toHaveLength(10,);
  });
});

describe("fetchUnrevealedShadowNotes + formatShadowSteering", () => {
  test("fetch returns hidden notes only, formatter wraps section", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "chat-1", world_id: "world-1", } as any,);
    await insertShadowNotes(db, "chat-1", ShadowNoteType.WorldSecret, "The king is a lich.", "2026-08-01T00:00:00Z",);
    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.Foreshadowing,
      "Surfaced already.",
      "2026-08-01T00:00:00Z",
      { status: ShadowNoteStatus.Revealed, } as any,
    );

    const notes = await fetchUnrevealedShadowNotes(db, "chat-1",);
    expect(notes,).toHaveLength(1,);
    expect(notes[0]?.content,).toBe("The king is a lich.",);

    const block = formatShadowSteering(notes,);
    expect(block,).toContain("The king is a lich.",);
    expect(block,).toContain("shadow_notes",);
    expect(formatShadowSteering([],),).toBe("",);
  });

  test("expired notes are filtered out of LLM injection (BUG-shadow-notes-table-missing-ttl)", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user1", "User 1", { id: "user-1", } as any,);
    await insertWorlds(db, "user-1", "Test World", { id: "world-1", } as any,);
    await insertChats(db, "Test Chat", "user-1", { id: "chat-1", world_id: "world-1", } as any,);
    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.WorldSecret,
      "Fresh.",
      "2026-08-01T00:00:00Z",
      { expires_at: "2099-01-01T00:00:00Z", } as any,
    );

    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.WorldSecret,
      "Stale.",
      "2026-08-01T00:00:00Z",
      { expires_at: "2020-01-01T00:00:00Z", } as any,
    );

    await insertShadowNotes(
      db,
      "chat-1",
      ShadowNoteType.WorldSecret,
      "No TTL.",
      "2026-08-01T00:00:00Z",
    );

    const notes = await fetchUnrevealedShadowNotes(db, "chat-1",);
    expect(notes.map((n,) => n.content),).toEqual(["Fresh.", "No TTL.",],);
  });
});

describe("gmNoteEntries", () => {
  test("player-class whitenotes first, then gm-class shadow notes", () => {
    const entries = gmNoteEntries(
      [{ type: "direction", content: "Keep the ruin ominous.", priority: 5, scope: "scene", message_id: null, },],
      [{ type: "foreshadowing", content: "The First Elder never sleeps.", trigger: null, visibility: "hidden", },],
    );

    expect(entries,).toEqual([
      {
        system: "notes",
        id: "whitenote-0",
        content: "Keep the ruin ominous.",
        visibility: "player",
      },
      {
        system: "gmNotes-shadow",
        id: "shadow-0",
        content: "The First Elder never sleeps.",
        visibility: "gm",
      },
    ],);
  });

  test("plain note text is the dedup key, not the labeled render", () => {
    const entries = gmNoteEntries(
      [{ type: "direction", content: "Slow-burn the betrayal.", priority: 7, scope: "story", message_id: null, },],
      [],
    );

    // Entry content is the bare note text so a fact another system already
    // submitted dedups; the labeled `- [type][priority][scope]` line is a
    // render detail owned by the section.
    expect(entries[0]!.content,).toBe("Slow-burn the betrayal.",);
  });
});
