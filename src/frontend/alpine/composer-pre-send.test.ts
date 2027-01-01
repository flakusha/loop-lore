// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the composer pre-send helpers
 * (TASK-chat-feature-entry-field-pre-send).
 *
 * Coverage targets the four public surfaces:
 *  - draft persistence (round-trip, expiry, multi-chat)
 *  - send gate (every blocking rule + allow paths)
 *  - validator (mentions, [PASS], initiative prefix, asset refs)
 *  - decodeStoredDraft malformed-input handling
 */
import { afterAll, afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { marked, } from "marked";
import { TurnStrategy, } from "../../db/enums-core/users";
import { createLogger, } from "../../logger";
import { setChoicePending, } from "../vn/pending-decision";
import {
  attachValidateDraft,
  computeSendBlocked,
  createComposerPreSend,
  decodeStoredDraft,
  DRAFT_STORAGE_KEY,
  DRAFT_TTL_MS,
  sendBlockedReasonText,
  validatePreSend,
} from "./composer-pre-send";

/** Build an in-memory Storage shim that satisfies the Storage interface. */
function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key,) {
      return map.has(key,) ? map.get(key,) ?? null : null;
    },
    key(index,) {
      return [...map.keys(),][index] ?? null;
    },
    removeItem(key,) {
      map.delete(key,);
    },
    setItem(key, value,) {
      map.set(key, value,);
    },
  };
}

/** Fixed clock: the TTL boundary assertions must not depend on wall time. */
const FIXED_NOW = 1_700_000_000_000;
describe("decodeStoredDraft", () => {
  test("returns null for empty input", () => {
    expect(decodeStoredDraft(null,),).toBeNull();
    expect(decodeStoredDraft("",),).toBeNull();
  });

  test("returns null for malformed JSON", () => {
    expect(decodeStoredDraft("not-json",),).toBeNull();
  });

  test("returns null when fields have wrong types", () => {
    expect(decodeStoredDraft(JSON.stringify({ chatId: 1, text: "x", savedAt: 0, },),),).toBeNull();
  });

  test("returns null when the draft has expired", () => {
    const old = { chatId: "c", text: "hi", savedAt: FIXED_NOW - DRAFT_TTL_MS - 1, };
    expect(decodeStoredDraft(JSON.stringify(old,), () => FIXED_NOW,),).toBeNull();
  });

  test("returns the parsed entry for a fresh, well-formed payload", () => {
    const raw = JSON.stringify({ chatId: "c", text: "hi", savedAt: FIXED_NOW, },);
    const out = decodeStoredDraft(raw, () => FIXED_NOW,);
    expect(out,).not.toBeNull();
    expect(out,).toEqual({ chatId: "c", text: "hi", savedAt: FIXED_NOW, },);
  });
});

describe("createComposerPreSend - draft persistence", () => {
  let storage: Storage;
  let clockNow: number;
  beforeEach(() => {
    storage = makeStorage();
    clockNow = 1_700_000_000_000;
  },);

  afterEach(() => {
    storage.clear();
  },);

  test("persistDraft writes a typed entry under the storage key", () => {
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    composer.persistDraft("chat-A", "hello",);
    const raw = storage.getItem(DRAFT_STORAGE_KEY,);
    expect(raw,).not.toBeNull();
    const map = JSON.parse(raw ?? "{}",) as Record<string, { chatId: string; text: string; savedAt: number }>;
    expect(map["chat-A"],).toEqual({ chatId: "chat-A", text: "hello", savedAt: clockNow, },);
  });

  test("persistDraft removes the entry when text is empty/whitespace", () => {
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    composer.persistDraft("chat-A", "hello",);
    composer.persistDraft("chat-A", "   ",);
    const raw = storage.getItem(DRAFT_STORAGE_KEY,);
    const map = JSON.parse(raw ?? "{}",) as Record<string, unknown>;
    expect(map["chat-A"],).toBeUndefined();
  });

  test("restoreDraft returns the stored text for the active chat", () => {
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    composer.persistDraft("chat-A", "draft one",);
    composer.persistDraft("chat-B", "draft two",);
    expect(composer.restoreDraft("chat-A",),).toBe("draft one",);
    expect(composer.restoreDraft("chat-B",),).toBe("draft two",);
  });

  test("restoreDraft returns null for an unknown chat id", () => {
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    composer.persistDraft("chat-A", "x",);
    expect(composer.restoreDraft("chat-Z",),).toBeNull();
  });

  test("restoreDraft evicts a stale entry beyond the TTL", () => {
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    composer.persistDraft("chat-A", "old",);
    // Advance the clock past the TTL.
    const stale = clockNow + DRAFT_TTL_MS + 10_000;
    const composerLater = createComposerPreSend({ storage, now: () => stale, },);
    expect(composerLater.restoreDraft("chat-A",),).toBeNull();
    // The stale entry is removed during eviction.
    const map = JSON.parse(storage.getItem(DRAFT_STORAGE_KEY,) ?? "{}",) as Record<string, unknown>;
    expect(map["chat-A"],).toBeUndefined();
  });

  test("restoreDraft returns null when storage is unavailable", () => {
    const composer = createComposerPreSend({ storage: null, now: () => clockNow, },);
    expect(composer.restoreDraft("chat-A",),).toBeNull();
    // persistDraft is a no-op without storage.
    composer.persistDraft("chat-A", "hi",);
    expect(storage.getItem(DRAFT_STORAGE_KEY,),).toBeNull();
  });

  test("restoreDraft returns null when storage holds malformed JSON", () => {
    storage.setItem(DRAFT_STORAGE_KEY, "not-json",);
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    expect(composer.restoreDraft("chat-A",),).toBeNull();
  });

  test("restoreDraft evicts an entry whose payload has wrong field types", () => {
    // chatId field is a number — decodeStoredDraft rejects, restoreDraft
    // must clean the bad entry so it does not linger across reloads.
    const bad = JSON.stringify({ chatId: 1, text: "x", savedAt: clockNow, },);
    storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ "chat-A": JSON.parse(bad,), },),);
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    expect(composer.restoreDraft("chat-A",),).toBeNull();
    const map = JSON.parse(storage.getItem(DRAFT_STORAGE_KEY,) ?? "{}",) as Record<string, unknown>;
    expect(map["chat-A"],).toBeUndefined();
  });

  test("persistDraft preserves existing drafts for other chats", () => {
    const composer = createComposerPreSend({ storage, now: () => clockNow, },);
    composer.persistDraft("chat-A", "a",);
    composer.persistDraft("chat-B", "b",);
    composer.persistDraft("chat-A", "a2",);
    expect(composer.restoreDraft("chat-A",),).toBe("a2",);
    expect(composer.restoreDraft("chat-B",),).toBe("b",);
  });
});

describe("computeSendBlocked", () => {
  const base = {
    activeChat: "chat-1",
    isPaused: false,
    currentActorId: "actor-1",
    impersonatingActorId: null as string | null,
    turnStrategy: TurnStrategy.RoundRobin,
    turnOrder: ["actor-1", "actor-2",],
    currentActorIdForTurn: "actor-1",
    userActorId: "actor-1",
  };

  test("blocks when no chat is active", () => {
    expect(computeSendBlocked({ ...base, activeChat: null, },),).toBe("no_active_chat",);
  });

  test("blocks when the chat is paused", () => {
    expect(computeSendBlocked({ ...base, isPaused: true, },),).toBe("chat_paused",);
  });

  test("blocks when neither impersonation nor user actor resolves", () => {
    expect(computeSendBlocked({
      ...base,
      userActorId: null,
    },),).toBe("no_actor_selected",);
  });

  test("blocks when the resolved actor is not the current speaker", () => {
    expect(computeSendBlocked({
      ...base,
      currentActorIdForTurn: "actor-2",
    },),).toBe("not_your_turn",);
  });

  test("blocks when the resolved actor is missing from the turn order", () => {
    expect(computeSendBlocked({
      ...base,
      userActorId: "actor-3",
      currentActorIdForTurn: "actor-3",
    },),).toBe("not_your_turn",);
  });

  test("allows when the resolved actor is the current speaker in round_robin", () => {
    expect(computeSendBlocked(base,),).toBeNull();
  });

  test("allows under scene_based when it is the current speaker's turn", () => {
    expect(computeSendBlocked({
      ...base,
      turnStrategy: TurnStrategy.SceneBased,
    },),).toBeNull();
  });

  test("does NOT block for freeform strategies (initiative / hybrid)", () => {
    for (const strategy of [TurnStrategy.Initiative, TurnStrategy.QuestDriven, TurnStrategy.Hybrid,]) {
      expect(computeSendBlocked({
        ...base,
        turnStrategy: strategy,
        // Even a non-current speaker is allowed client-side.
        currentActorIdForTurn: "actor-2",
      },),).toBeNull();
    }
  });

  test("does NOT block when turnStrategy is null (direct chat / unset)", () => {
    expect(computeSendBlocked({
      ...base,
      turnStrategy: null,
      currentActorIdForTurn: "actor-2",
    },),).toBeNull();
  });

  test("treats impersonatingActorId as the resolved actor", () => {
    expect(computeSendBlocked({
      ...base,
      userActorId: "actor-1",
      impersonatingActorId: "actor-2",
      currentActorIdForTurn: "actor-2",
      turnOrder: ["actor-2", "actor-1",],
    },),).toBeNull();

    // Impersonated actor that is not the current speaker → blocked.
    expect(computeSendBlocked({
      ...base,
      userActorId: "actor-1",
      impersonatingActorId: "actor-2",
      currentActorIdForTurn: "actor-1",
      turnOrder: ["actor-2", "actor-1",],
    },),).toBe("not_your_turn",);
  });

  test("allows impersonating the current actor even when excluded from turnOrder", () => {
    // The server turn-order view omits impersonated actors from the
    // AI-eligible order, while currentActorId is the effective character.
    expect(computeSendBlocked({
      ...base,
      userActorId: "actor-1",
      impersonatingActorId: "actor-2",
      currentActorIdForTurn: "actor-2",
      turnOrder: ["actor-1",],
    },),).toBeNull();

    // Wrong current speaker is still blocked.
    expect(computeSendBlocked({
      ...base,
      userActorId: "actor-1",
      impersonatingActorId: "actor-2",
      currentActorIdForTurn: "actor-1",
      turnOrder: ["actor-1",],
    },),).toBe("not_your_turn",);

    // Non-impersonated users still need turnOrder membership.
    expect(computeSendBlocked({
      ...base,
      userActorId: "actor-2",
      impersonatingActorId: null,
      currentActorIdForTurn: "actor-2",
      turnOrder: ["actor-1",],
    },),).toBe("not_your_turn",);
  });

  test("allows impersonating the current actor under scene_based when excluded from turnOrder", () => {
    expect(computeSendBlocked({
      ...base,
      turnStrategy: TurnStrategy.SceneBased,
      userActorId: "actor-1",
      impersonatingActorId: "actor-2",
      currentActorIdForTurn: "actor-2",
      turnOrder: ["actor-1",],
    },),).toBeNull();
  });

  test("treats an empty turn order as 'order not yet computed' → allow", () => {
    expect(computeSendBlocked({
      ...base,
      turnOrder: [],
      currentActorIdForTurn: null,
    },),).toBeNull();
  });
});

describe("sendBlockedReasonText", () => {
  test("returns a non-empty string for every reason", () => {
    for (const reason of ["no_active_chat", "chat_paused", "no_actor_selected", "not_your_turn",] as const) {
      expect(sendBlockedReasonText(reason,).length,).toBeGreaterThan(0,);
    }
  });
});

describe("validatePreSend", () => {
  beforeEach(() => {
    createLogger({ level: "error", },);
  },);

  const participants = [
    { actorId: "a1", displayName: "Alice", },
    { actorId: "a2", displayName: "Bob", },
  ];

  test("flags an empty draft as not ok", () => {
    const out = validatePreSend("", participants, [],);
    expect(out.ok,).toBe(false,);
    expect(out.mentionedActorIds,).toEqual([],);
  });

  test("resolves @-mentions against the participant set", () => {
    const out = validatePreSend("hello @Alice and @Bob!", participants, [],);
    expect(out.ok,).toBe(true,);
    expect(out.mentionedActorIds,).toEqual(["a1", "a2",],);
    expect(out.unresolvedMentions,).toEqual([],);
  });

  test("flags unresolved mentions", () => {
    const out = validatePreSend("@Carol @Alice", participants, [],);
    expect(out.unresolvedMentions,).toEqual(["Carol",],);
    expect(out.mentionedActorIds,).toEqual(["a1",],);
  });

  test("detects the [PASS] opt-out token", () => {
    expect(validatePreSend("I'm done here [PASS]", participants, [],).isPassToken,).toBe(true,);
    expect(validatePreSend("just chatting", participants, [],).isPassToken,).toBe(false,);
  });

  test("detects the initiative `>>` prefix", () => {
    expect(validatePreSend(">> acting first", participants, [],).isInitiativeClaim,).toBe(true,);
    expect(validatePreSend("no prefix here", participants, [],).isInitiativeClaim,).toBe(false,);
  });

  test("flags unknown asset: refs against pendingAssetIds", () => {
    const out = validatePreSend(
      "see asset:uploaded and asset:ghost",
      participants,
      ["uploaded",],
    );

    expect(out.unknownAssetRefs,).toEqual(["ghost",],);
  });

  test("treats all-known asset refs as unknown-free", () => {
    const out = validatePreSend(
      "see asset:a1 and asset:a2",
      participants,
      ["a1", "a2",],
    );

    expect(out.unknownAssetRefs,).toEqual([],);
  });

  test("does not report an email address as an unresolved mention", () => {
    const out = validatePreSend("mail me at bob@example.com", participants, [],);
    expect(out.unresolvedMentions,).toEqual([],);
  });

  test("deduplicates repeated unresolved mentions", () => {
    const out = validatePreSend("@Carol @Carol @Carol", participants, [],);
    expect(out.unresolvedMentions,).toEqual(["Carol",],);
  });
});

describe("attachValidateDraft", () => {
  test("exposes validateDraft wired to validatePreSend", () => {
    const base = createComposerPreSend({ storage: makeStorage(), },);
    const composed = attachValidateDraft(base,);
    const result = composed.validateDraft("hi @Alice", [{ actorId: "a1", displayName: "Alice", },], [],);
    expect(result.ok,).toBe(true,);
    expect(result.mentionedActorIds,).toEqual(["a1",],);
  });

  test("preserves the underlying factory fields", () => {
    const base = createComposerPreSend({ storage: makeStorage(), },);
    const composed = attachValidateDraft(base,);
    expect(composed._draftStorageKey,).toBe(DRAFT_STORAGE_KEY,);
    expect(composed._draftTtlMs,).toBe(DRAFT_TTL_MS,);
  });
});

describe("isSendBlocked side-effects", () => {
  test("updates _sendBlockedReason + _sendBlockedHint on the host object", () => {
    const host = attachValidateDraft(createComposerPreSend({ storage: makeStorage(), },),) as {
      isSendBlocked: ReturnType<typeof createComposerPreSend>["isSendBlocked"];
      _sendBlockedReason: string | null;
      _sendBlockedHint: string;
      _turnSkipSuggested: boolean;
    };

    const reason = host.isSendBlocked({
      activeChat: null,
      isPaused: false,
      currentActorId: null,
      impersonatingActorId: null,
      turnStrategy: null,
      turnOrder: [],
      currentActorIdForTurn: null,
      userActorId: null,
    },);

    expect(reason,).toBe("no_active_chat",);
    expect(host._sendBlockedReason,).toBe("no_active_chat",);
    expect(host._sendBlockedHint.length,).toBeGreaterThan(0,);
    // no_active_chat is not a hard gate — there is no chat to skip in.
    expect(host._turnSkipSuggested,).toBe(false,);

    host.isSendBlocked({
      activeChat: "chat-1",
      isPaused: false,
      currentActorId: "actor-1",
      impersonatingActorId: null,
      turnStrategy: null,
      turnOrder: [],
      currentActorIdForTurn: null,
      userActorId: "actor-1",
    },);

    expect(host._sendBlockedReason,).toBeNull();
    expect(host._sendBlockedHint,).toBe("",);
    expect(host._turnSkipSuggested,).toBe(false,);
  });

  test("suggests the skip control only for hard gates", () => {
    const host = attachValidateDraft(createComposerPreSend({ storage: makeStorage(), },),) as {
      isSendBlocked: ReturnType<typeof createComposerPreSend>["isSendBlocked"];
      _turnSkipSuggested: boolean;
    };

    host.isSendBlocked({
      activeChat: "chat-1",
      isPaused: true,
      currentActorId: "actor-1",
      impersonatingActorId: null,
      turnStrategy: null,
      turnOrder: [],
      currentActorIdForTurn: null,
      userActorId: "actor-1",
    },);

    expect(host._turnSkipSuggested,).toBe(true,);

    host.isSendBlocked({
      activeChat: "chat-1",
      isPaused: false,
      currentActorId: "actor-1",
      impersonatingActorId: null,
      turnStrategy: "round_robin",
      turnOrder: ["actor-1", "actor-2",],
      currentActorIdForTurn: "actor-2",
      userActorId: "actor-1",
    },);

    expect(host._turnSkipSuggested,).toBe(true,);

    host.isSendBlocked({
      activeChat: "chat-1",
      isPaused: false,
      currentActorId: "actor-1",
      impersonatingActorId: null,
      turnStrategy: "round_robin",
      turnOrder: ["actor-1", "actor-2",],
      currentActorIdForTurn: "actor-1",
      userActorId: "actor-1",
    },);

    expect(host._turnSkipSuggested,).toBe(false,);
  });
});

type PreviewGlobals = { __DOMPurify?: { sanitize(html: string,): string }; __marked?: unknown };

// `__DOMPurify` is installed app-wide by src/frontend/chat-vendor.ts.
// clearPreviewSanitizer() must keep deleting it (the fallback test below asserts
// the no-sanitizer path), so snapshot the load-time value and put it back once
// this file is done, or every later file in a shared process loses it.
const realDOMPurify = (globalThis as unknown as PreviewGlobals).__DOMPurify;

function setPreviewSanitizer(): void {
  (globalThis as unknown as PreviewGlobals).__DOMPurify = {
    sanitize(html: string,): string {
      return html.replace(/<script[\s\S]*?<\/script>/gi, "",);
    },
  };
}

function clearPreviewSanitizer(): void {
  delete (globalThis as unknown as PreviewGlobals).__DOMPurify;
}

// `__marked` is installed app-wide by src/frontend/chat-vendor.ts, exactly like
// `__DOMPurify`. The markdown tests install the real renderer the app ships and
// restore the load-time value afterwards.
const realMarked = (globalThis as unknown as PreviewGlobals).__marked;

function setMarkdownRenderer(): void {
  (globalThis as unknown as PreviewGlobals).__marked = marked;
}

afterAll(() => {
  (globalThis as unknown as PreviewGlobals).__DOMPurify = realDOMPurify;
  (globalThis as unknown as PreviewGlobals).__marked = realMarked;
},);

/** Attach a fake `$refs.messageInput` to a factory-built composer. */
function withMessageInput(
  composer: ReturnType<typeof createComposerPreSend>,
  value: string,
): ReturnType<typeof createComposerPreSend> {
  const host = composer as ReturnType<typeof createComposerPreSend> & {
    $refs: Record<string, unknown>;
  };

  host.$refs = { messageInput: { value, }, };
  return composer;
}

describe("composer preview", () => {
  test("preview is off by default", () => {
    expect(createComposerPreSend({ storage: makeStorage(), },)._showComposerPreview,).toBe(false,);
  });

  test("toggleComposerPreview flips the flag", () => {
    const composer = createComposerPreSend({ storage: makeStorage(), },);
    composer.toggleComposerPreview();
    expect(composer._showComposerPreview,).toBe(true,);
    composer.toggleComposerPreview();
    expect(composer._showComposerPreview,).toBe(false,);
  });

  test("composerPreviewHtml sanitizes the message input value", () => {
    setPreviewSanitizer();
    try {
      const composer = withMessageInput(
        createComposerPreSend({ storage: makeStorage(), },),
        "hello <script>alert(1)</script>",
      );

      const html = composer.composerPreviewHtml();
      expect(html,).toContain("hello",);
      expect(html,).not.toContain("<script",);
    } finally {
      clearPreviewSanitizer();
    }
  });

  test("composerPreviewHtml renders markdown through the shared renderer", () => {
    setPreviewSanitizer();
    setMarkdownRenderer();
    try {
      const composer = withMessageInput(
        createComposerPreSend({ storage: makeStorage(), },),
        "hello **world**",
      );

      expect(composer.composerPreviewHtml(),).toContain("<strong>world</strong>",);
    } finally {
      clearPreviewSanitizer();
    }
  });

  test("composerPreviewHtml expands allowlisted shortcodes", () => {
    setPreviewSanitizer();
    setMarkdownRenderer();
    try {
      const composer = withMessageInput(
        createComposerPreSend({ storage: makeStorage(), },),
        "burning :fire:",
      );

      expect(composer.composerPreviewHtml(),).toContain("🔥",);
    } finally {
      clearPreviewSanitizer();
    }
  });

  test("composerPreviewHtml escapes the source text without a sanitizer", () => {
    clearPreviewSanitizer();
    const composer = withMessageInput(
      createComposerPreSend({ storage: makeStorage(), },),
      "plain <b>text</b>",
    );

    const html = composer.composerPreviewHtml();
    expect(html,).toBe("plain &lt;b&gt;text&lt;/b&gt;",);
    // The preview is bound with x-html: the fallback must never emit markup.
    expect(html,).not.toContain("<b>",);
  });

  test("composerPreviewHtml escapes quotes in the no-sanitizer fallback", () => {
    clearPreviewSanitizer();
    const composer = withMessageInput(
      createComposerPreSend({ storage: makeStorage(), },),
      'x" onerror="alert(1)',
    );

    const html = composer.composerPreviewHtml();
    expect(html,).not.toContain('"',);
    expect(html,).toBe("x&quot; onerror=&quot;alert(1)",);
  });

  test("handlePreviewKeydown toggles only on Ctrl+Shift+P", () => {
    const composer = createComposerPreSend({ storage: makeStorage(), },);
    const chord = (key: string, ctrlKey: boolean, shiftKey: boolean,) => ({
      ctrlKey,
      shiftKey,
      key,
      preventDefault() {},
    });

    composer.handlePreviewKeydown(chord("P", true, true,) as unknown as KeyboardEvent,);
    expect(composer._showComposerPreview,).toBe(true,);
    composer.handlePreviewKeydown(chord("p", true, true,) as unknown as KeyboardEvent,);
    expect(composer._showComposerPreview,).toBe(false,);
    const misses = [["P", false, true,], ["P", true, false,], ["x", true, true,],] as const;
    for (const [key, ctrl, shift,] of misses) {
      composer.handlePreviewKeydown(chord(key, ctrl, shift,) as unknown as KeyboardEvent,);
      expect(composer._showComposerPreview,).toBe(false,);
    }
  });
});

describe("stream preference", () => {
  test("streams by default", () => {
    expect(createComposerPreSend({ storage: makeStorage(), },)._streamResponses,).toBe(true,);
  });

  test("persists per chat under loop-lore:stream-pref:<chatId>", () => {
    const storage = makeStorage();
    const composer = createComposerPreSend({ storage, },);
    expect(composer.getStreamPreference("chat-A",),).toBe(true,);
    composer.setStreamPreference("chat-A", false,);
    expect(composer.getStreamPreference("chat-A",),).toBe(false,);
    expect(composer.getStreamPreference("chat-B",),).toBe(true,);
    expect(storage.getItem("loop-lore:stream-pref:chat-A",),).toBe("false",);
  });

  test("toggleStreamResponses flips and persists globally without an active chat", () => {
    const storage = makeStorage();
    const composer = createComposerPreSend({ storage, },);
    composer.toggleStreamResponses();
    expect(composer._streamResponses,).toBe(false,);
    expect(storage.getItem("loop-lore:stream-pref",),).toBe("false",);
    expect(composer.getStreamPreference("chat-A",),).toBe(false,);
  });

  test("toggleStreamResponses persists per chat when one is active", () => {
    const storage = makeStorage();
    const composer = createComposerPreSend({ storage, },);
    (composer as unknown as { activeChat: string }).activeChat = "chat-A";
    composer.toggleStreamResponses();
    expect(storage.getItem("loop-lore:stream-pref:chat-A",),).toBe("false",);
    expect(composer.getStreamPreference("chat-A",),).toBe(false,);
    expect(composer.getStreamPreference("chat-B",),).toBe(true,);
  });

  describe("reactive composer send gate", () => {
    type GateHost = ReturnType<typeof createComposerPreSend> & Record<string, unknown>;

    /** Build a host with the reactive ChatState fields the gate reads. */
    function gateHost(): GateHost {
      const host = createComposerPreSend({ storage: null, },) as GateHost;
      host.activeChat = "chat-1";
      host._participants = [{ actor_id: "u1", actor_type: "user", },];
      host._turnOrder = {
        strategy: TurnStrategy.RoundRobin,
        currentActorId: "u1",
        order: [{ actor_id: "u1", }, { actor_id: "npc", },],
      };

      return host;
    }

    afterEach(() => {
      setChoicePending(false,);
    },);

    test("allows a human send when it is their turn", () => {
      const host = gateHost();
      expect(host.sendBlockedReason,).toBeNull();
      expect(host.sendGateHint,).toBe("",);
      expect(host.turnSkipSuggested,).toBe(false,);
    });

    test("inactive chat, pause and strict turn order share the pure verdict", () => {
      const host = gateHost();
      host.activeChat = null;
      expect(host.sendBlockedReason,).toBe("no_active_chat",);

      host.activeChat = "chat-1";
      host._groupPaused = true;
      expect(host.sendBlockedReason,).toBe("chat_paused",);
      expect(host.sendGateHint,).toContain("paused",);

      host._groupPaused = false;
      host._turnOrder = {
        strategy: TurnStrategy.RoundRobin,
        currentActorId: "npc",
        order: [{ actor_id: "u1", }, { actor_id: "npc", },],
      };

      expect(host.sendBlockedReason,).toBe("not_your_turn",);
      expect(host.turnSkipSuggested,).toBe(true,);
    });

    test("a pending VN choice blocks with a visible reason and skip affordance", () => {
      setChoicePending(true,);
      const host = gateHost();
      expect(host.sendBlockedReason,).toBe("pending_choice",);
      expect(host.sendGateHint,).toContain("choice",);
      expect(host.turnSkipSuggested,).toBe(true,);
    });

    test("draft persistence keeps working while send is blocked", () => {
      const storage = makeStorage();
      const host = gateHost();
      host._groupPaused = true;
      host.restoreDraft = createComposerPreSend({ storage, },).restoreDraft;
      host.persistDraft = createComposerPreSend({ storage, },).persistDraft;
      expect(host.sendBlockedReason,).toBe("chat_paused",);
      host.persistDraft("chat-1", "draft while paused",);
      expect(host.restoreDraft("chat-1",),).toBe("draft while paused",);
    });

    test("the composer template disables send on the reactive verdict", async () => {
      const html = await Bun.file("src/components/chat/input-area.html",).text();
      const button = html.match(/<button[\s\S]*?data-testid="send-button"[\s\S]*?>/,)?.[0] ?? "";
      expect(button,).toContain(':disabled="!activeChat || sendBlockedReason !== null || !canWriteToChat"',);
      expect(button,).toContain(":title=\"sendGateHint || t('chat.input.send')\"",);
      expect(html,).toContain('x-text="sendGateHint"',);
    });
  });
});
