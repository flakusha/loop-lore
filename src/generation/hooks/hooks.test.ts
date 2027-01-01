/**
 * Hook Chain Integration Tests
 *
 * Tests the hook registry, chain runner, and individual hooks
 * (mood, emotion, nsfw, moderation) in isolation and in chain.
 */
import { afterAll, beforeAll, describe, expect, mock, test, } from "bun:test";
import { createLogger, } from "../../logger";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import { EmotionHook, } from "./emotion-hook";
import { ModerationHook, } from "./moderation-hook";
import { MoodHook, } from "./mood-hook";
import { NsfwHook, type NsfwHookDeps, } from "./nsfw-hook";
import { clearHooks, getRegisteredHooks, initDefaultHooks, registerHook, runHookChain, } from "./registry";
import type { HookContext, } from "./types";

// ── Helpers ──────────────────────────────────────────────────

/**
 * @param overrides
 */
function makeContext(overrides?: Partial<HookContext>,): HookContext {
  return {
    chatId: "chat-1",
    actorId: "actor-1",
    userId: "user-1",
    content: "Hello world",
    config: { hooks: { enableModerationLlmClassifier: false, }, } as any,
    nsfwConfig: {
      allowNsfw: true,
      nsfwMinAge: 18,
      consentRequired: true,
      useLlmClassifier: false,
    },
    db: {} as any,
    ...overrides,
  };
}

/** */
function makeModStub(): NsfwModerationService {
  return {
    getEffectiveNsfw: async () => ({ enabled: true, source: "test_stub", }),
    recordAction: async () => ({}) as never,
  } as unknown as NsfwModerationService;
}

/**
 * @param deps
 */
function makeNsfwHook(deps?: Partial<NsfwHookDeps>,): NsfwHook {
  return new NsfwHook({ modService: makeModStub(), ...deps, },);
}

// ── Registry ─────────────────────────────────────────────────

describe("hook registry", () => {
  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  afterAll(() => {
    clearHooks();
  },);

  test("registerHook adds to registry", () => {
    clearHooks();
    const hook = new MoodHook();
    registerHook(hook,);
    expect(getRegisteredHooks(),).toHaveLength(1,);
    expect(getRegisteredHooks()[0]!.name,).toBe("mood",);
  });

  test("clearHooks empties registry", () => {
    registerHook(new MoodHook(),);
    registerHook(new EmotionHook(),);
    clearHooks();
    expect(getRegisteredHooks(),).toHaveLength(0,);
  });

  test("initDefaultHooks registers all 5 hooks (incl. immersion gate)", () => {
    initDefaultHooks();
    const hooks = getRegisteredHooks();
    expect(hooks,).toHaveLength(5,);
    expect(hooks.map((h,) => h.name),).toEqual(["mood", "emotion", "nsfw", "moderation", "immersion-gate",],);
  });
});

// ── MoodHook ─────────────────────────────────────────────────

describe("MoodHook", () => {
  const hook = new MoodHook();

  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  test("name and eventTypes", () => {
    expect(hook.name,).toBe("mood",);
    expect(hook.eventTypes,).toEqual(["mood_shift",],);
  });

  test("canHandle returns false for short content", async () => {
    const ctx = makeContext({ content: "Hi", },);
    expect(await hook.canHandle("Hi", ctx,),).toBe(false,);
  });

  test("canHandle returns true for content > 10 chars", async () => {
    const ctx = makeContext({ content: "I am so happy today!", },);
    expect(await hook.canHandle("I am so happy today!", ctx,),).toBe(true,);
  });

  test("canHandle returns false for private content", async () => {
    const ctx = makeContext({ content: "I am so happy today!", privacyLevel: "private", },);
    expect(await hook.canHandle("I am so happy today!", ctx,),).toBe(false,);
  });

  test("execute detects positive mood", async () => {
    const ctx = makeContext({ content: "I am so happy and joyful today!", },);
    const result = await hook.execute("I am so happy and joyful today!", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.eventType,).toBe("mood_shift",);
    expect(result.data?.dominantMood,).toBe("positive",);
    // Whole-word tokenizer matches "happy" only ("joyful" is not "joy"):
    // 1 indicator × intensity 1 × confidence 1 → +3.
    expect(result.data?.delta,).toBe(3,);
    expect(result.data?.intensity,).toBe(1,);
    expect(result.data?.dominanceRatio,).toBe(1,);
  });

  test("execute detects negative mood", async () => {
    const ctx = makeContext({ content: "I feel sad and angry and frustrated.", },);
    const result = await hook.execute("I feel sad and angry and frustrated.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.dominantMood,).toBe("negative",);
    // 3 indicators: intensity min(1 + log2(3), 2.5) = 2.5, confidence 1 →
    // round(-3 * 2.5) = -7 (JS rounds -7.5 toward +Infinity).
    expect(result.data?.delta,).toBe(-7,);
  });

  test("does not match positive words inside larger words", async () => {
    const ctx = makeContext({ content: "I am unhappy and filled with unhappiness.", },);
    const result = await hook.execute("I am unhappy and filled with unhappiness.", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("regression: greatly does not match any indicator list word", async () => {
    const ctx = makeContext({ content: "The view improved greatly that evening.", },);
    const result = await hook.execute("The view improved greatly that evening.", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("scales positive delta with indicator count up to the cap", async () => {
    const two = await hook.execute(
      "I am happy and full of joy today!",
      makeContext({
        content: "I am happy and full of joy today!",
      },),
    );

    expect(two.data?.delta,).toBe(6,);
    expect(two.data?.intensity,).toBe(2,);

    // 8 indicators hit the 2.5 intensity cap: round(3 * 2.5) = 8.
    const content = "happy joy delighted ecstatic pleased grateful thankful excited";
    const eight = await hook.execute(content, makeContext({ content, },),);
    expect(eight.data?.indicators,).toHaveLength(8,);
    expect(eight.data?.intensity,).toBe(2.5,);
    expect(eight.data?.delta,).toBe(8,);
  });

  test("shrinks delta when dominant mood is contested", async () => {
    const content = "I am happy yet also sad today.";
    const result = await hook.execute(content, makeContext({ content, },),);
    expect(result.data?.dominantMood,).toBe("positive",);
    expect(result.data?.dominanceRatio,).toBe(0.5,);
    // 2 indicators → intensity 2; confidence 0.5 + 0.5*0.5 = 0.75;
    // round(3 * 2 * 0.75) = round(4.5) = 5.
    expect(result.data?.delta,).toBe(5,);
  });

  test("neutral dominant mood produces zero delta", async () => {
    const content = "I am calm and peaceful today.";
    const result = await hook.execute(content, makeContext({ content, },),);
    expect(result.handled,).toBe(true,);
    expect(result.data?.dominantMood,).toBe("neutral",);
    expect(result.data?.delta,).toBe(0,);
  });

  test("execute returns unhandled for neutral content", async () => {
    const ctx = makeContext({ content: "The weather is okay today.", },);
    const result = await hook.execute("The weather is okay today.", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("execute includes actorId and chatId in data payload", async () => {
    const ctx = makeContext({ content: "I am so happy and joyful today!", },);
    const result = await hook.execute("I am so happy and joyful today!", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.actorId,).toBe("actor-1",);
    expect(result.data?.chatId,).toBe("chat-1",);
  });

  test("execute amplifies delta for NSFW-rated actors", async () => {
    const ctx = makeContext({
      content: "I am so happy and joyful today!",
      actorContentRating: "nsfw_intense",
    },);

    const result = await hook.execute("I am so happy and joyful today!", ctx,);
    expect(result.handled,).toBe(true,);
    // NSFW actor: base delta 3 * 1.5 = 4.5 → Math.round → 5
    expect(result.data?.delta,).toBe(5,);
  });

  test("execute uses base delta for SFW-rated actors", async () => {
    const ctx = makeContext({
      content: "I am so happy and joyful today!",
      actorContentRating: "sfw",
    },);

    const result = await hook.execute("I am so happy and joyful today!", ctx,);
    expect(result.handled,).toBe(true,);
    // SFW actor: base delta 3 (no amplification)
    expect(result.data?.delta,).toBe(3,);
  });
});

// ── EmotionHook ──────────────────────────────────────────────

describe("EmotionHook", () => {
  const hook = new EmotionHook();

  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  test("name and eventTypes", () => {
    expect(hook.name,).toBe("emotion",);
    expect(hook.eventTypes,).toEqual(["emotion_change",],);
  });

  test("canHandle returns false for short content", async () => {
    const ctx = makeContext();
    expect(await hook.canHandle("Hi", ctx,),).toBe(false,);
  });

  test("canHandle returns false for private content", async () => {
    const ctx = makeContext({ privacyLevel: "private", },);
    expect(await hook.canHandle("I am so happy today!", ctx,),).toBe(false,);
  });

  test("execute detects joy", async () => {
    const ctx = makeContext({ content: "She laughed with pure joy and happiness.", },);
    const result = await hook.execute("She laughed with pure joy and happiness.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.eventType,).toBe("emotion_change",);
    expect(result.data?.dominantEmotion,).toBe("happy",);
  });

  test("execute detects anger", async () => {
    const ctx = makeContext({ content: "He was furious and full of rage.", },);
    const result = await hook.execute("He was furious and full of rage.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.dominantEmotion,).toBe("angry",);
  });

  test("execute detects fear", async () => {
    const ctx = makeContext({ content: "She was terrified and scared beyond belief.", },);
    const result = await hook.execute("She was terrified and scared beyond belief.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.dominantEmotion,).toBe("fearful",);
  });

  test("execute detects love", async () => {
    const ctx = makeContext({ content: "He felt deep love and tender affection.", },);
    const result = await hook.execute("He felt deep love and tender affection.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.dominantEmotion,).toBe("loving",);
  });

  test("execute returns unhandled for emotionless content", async () => {
    const ctx = makeContext({ content: "The rock formation is tall.", },);
    const result = await hook.execute("The rock formation is tall.", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("does not match happy as a substring of unhappy", async () => {
    const ctx = makeContext({ content: "She seemed unhappy with the result.", },);
    const result = await hook.execute("She seemed unhappy with the result.", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("execute includes actorId and chatId in data payload", async () => {
    const ctx = makeContext({ content: "She laughed with pure joy and happiness.", },);
    const result = await hook.execute("She laughed with pure joy and happiness.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.actorId,).toBe("actor-1",);
    expect(result.data?.chatId,).toBe("chat-1",);
  });
});

// ── NsfwHook ─────────────────────────────────────────────────

describe("NsfwHook", () => {
  const hook = makeNsfwHook();

  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  test("name and eventTypes", () => {
    expect(hook.name,).toBe("nsfw",);
    expect(hook.eventTypes,).toEqual(["nsfw_gate", "privacy_check",],);
  });

  test("canHandle returns false when NSFW disabled", async () => {
    const ctx = makeContext({
      content: "This is suggestive content with enough length.",
      nsfwConfig: {
        allowNsfw: false,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    expect(await hook.canHandle("This is suggestive content with enough length.", ctx,),).toBe(false,);
  });

  test("canHandle returns true even for short content (no length bypass)", async () => {
    const ctx = makeContext({
      content: "bad",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    expect(await hook.canHandle("bad", ctx,),).toBe(true,);
  });

  test("canHandle returns true when NSFW enabled and content long enough", async () => {
    const ctx = makeContext({
      content: "This is suggestive content with enough length.",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    expect(await hook.canHandle("This is suggestive content with enough length.", ctx,),).toBe(true,);
  });

  test("execute blocks intense content under mild policy", async () => {
    const ctx = makeContext({
      content: "The graphic and explicit scene was brutal and violent.",
      nsfwPolicy: "mild",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("The graphic and explicit scene was brutal and violent.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBe(true,);
    expect(result.data?.nsfwLevel,).toBe("intense",);
    expect(result.data?.blocked,).toBe(true,);
  });

  test("execute allows moderate content under intense policy", async () => {
    const ctx = makeContext({
      content: "The suggestive and provocative dance was steamy.",
      nsfwPolicy: "intense",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("The suggestive and provocative dance was steamy.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBeFalsy();
    expect(result.data?.nsfwLevel,).toBe("moderate",);
    expect(result.data?.allowed,).toBe(true,);
  });

  test("execute returns unhandled for SFW content", async () => {
    const ctx = makeContext({
      content: "They walked through the garden and admired the flowers.",
      nsfwPolicy: "mild",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("They walked through the garden and admired the flowers.", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("keyword pass has no extreme tier (extreme content drops to intense)", async () => {
    const ctx = makeContext({
      content: "The graphic and explicit scene was brutal beyond belief.",
      nsfwPolicy: "intense",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("The graphic and explicit scene was brutal beyond belief.", ctx,);
    // Graphic terms map to the intense tier, not a hard-named extreme keyword tier.
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBeFalsy();
    expect(result.data?.nsfwLevel,).toBe("intense",);
    expect(result.data?.allowed,).toBe(true,);
  });

  test("execute includes actorId and chatId in payload", async () => {
    const ctx = makeContext({
      content: "The graphic and explicit scene was brutal and violent.",
      nsfwPolicy: "mild",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("The graphic and explicit scene was brutal and violent.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.actorId,).toBe("actor-1",);
    expect(result.data?.chatId,).toBe("chat-1",);
  });

  test("blocked_by_override data carries actorId and chatId", async () => {
    const overriddenHook = makeNsfwHook({
      modService: {
        getEffectiveNsfw: async () => ({ enabled: false, source: "user_override", }),
        recordAction: async () => ({}) as never,
      } as unknown as NsfwModerationService,
    },);

    const ctx = makeContext({ chatId: "chat-9", actorId: "actor-9", },);
    const result = await overriddenHook.execute("Whatever content here", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBe(true,);
    expect(result.data?.nsfwLevel,).toBe("blocked_by_override",);
    expect(result.data?.actorId,).toBe("actor-9",);
    expect(result.data?.chatId,).toBe("chat-9",);
  });

  test("infra failure fails open, audits verdict_unavailable and carries ids", async () => {
    const errorHook = makeNsfwHook({
      modService: {
        getEffectiveNsfw: async () => {
          throw new Error("mod service down",);
        },
        recordAction: async () => ({}) as never,
      } as unknown as NsfwModerationService,
    },);

    const auditRows: Record<string, unknown>[] = [];
    const db = {
      insertInto: () => ({
        values: (row: Record<string, unknown>,) => ({
          execute: async () => {
            auditRows.push(row,);
          },
        }),
      }),
    } as unknown as HookContext["db"];

    // Explicit content under a mild policy would block on a content verdict;
    // an infrastructure failure must instead allow it (consent-gate parity).
    const ctx = makeContext({ chatId: "chat-9", actorId: "actor-9", nsfwPolicy: "mild", db, },);
    const result = await errorHook.execute("The graphic and explicit scene was brutal and violent.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBeFalsy();
    expect(result.data?.nsfwLevel,).toBe("verdict_unavailable",);
    expect(result.data?.allowed,).toBe(true,);
    expect(result.data?.blocked,).toBe(false,);
    expect(result.data?.actorId,).toBe("actor-9",);
    expect(result.data?.chatId,).toBe("chat-9",);
    // Not a silent allow: the audit row records the unavailable verdict.
    expect(auditRows,).toHaveLength(1,);
    expect(auditRows[0]!.action,).toBe("allowed",);
    expect(String(auditRows[0]!.message,),).toContain("verdict_unavailable",);
  });

  test("contract enforcement: blocks content exceeding user max_rating", async () => {
    const ctx = makeContext({
      content: "The suggestive and provocative dance was steamy.",
      actorContentRating: "nsfw_intense",
      maxUserRating: "nsfw_mild",
      chatNsfwOverride: "nsfw_intense",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("The suggestive and provocative dance was steamy.", ctx,);
    // moderate content > effective_limit(mild) → blocked
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBe(true,);
    expect(result.data?.blocked,).toBe(true,);
  });

  test("contract enforcement: allows content within all three limits", async () => {
    const ctx = makeContext({
      content: "The suggestive and provocative dance was steamy.",
      actorContentRating: "nsfw_extreme",
      maxUserRating: "nsfw_intense",
      chatNsfwOverride: "nsfw_extreme",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await hook.execute("The suggestive and provocative dance was steamy.", ctx,);
    // moderate content <= effective_limit(min(extreme, intense, extreme)=intense) → allowed
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBeFalsy();
    expect(result.data?.allowed,).toBe(true,);
  });

  describe("LLM classifier", () => {
    // The LLM tap is only reached for keyword-"none" content when
    // useLlmClassifier is true. Inject a mock runner so no real LLM call fires.
    /**
     * @param content
     * @param extraNsfw
     */
    function llmLlContext(content: string, extraNsfw?: Record<string, unknown>,) {
      return makeContext({
        content,
        nsfwPolicy: "mild",
        // Test double: partial NsfwConfig + useLlmClassifier flag.
        nsfwConfig: {
          allowNsfw: true,
          nsfwMinAge: 18,
          consentRequired: true,
          useLlmClassifier: true,
          ...extraNsfw,
        } as unknown as HookContext["nsfwConfig"],
        // Test double: only templates.llm is read by the hook.
        config: {
          templates: {
            llm: {
              systemPrompts: { nsfw: "custom nsfw classifier", },
            },
          },
        } as unknown as HookContext["config"],
        db: {} as unknown as HookContext["db"],
      },);
    }

    test("classifies content the keyword pass missed via the nsfw prompt", async () => {
      const aux = mock(async () => ({
        content: JSON.stringify({ rating: "nsfw_intense", confidence: 0.9, },),
      }));

      const llmHook = makeNsfwHook({ callAux: aux as unknown as NsfwHookDeps["callAux"], },);
      const ctx = llmLlContext("The two embraced in a long, lingering way.",);

      const result = await llmHook.execute("The two embraced in a long, lingering way.", ctx,);
      expect(aux,).toHaveBeenCalled();
      expect(result.handled,).toBe(true,);
      expect(result.data?.nsfwLevel,).toBe("intense",);
      // intense > mild policy → blocked
      expect(result.suppressContent,).toBe(true,);
    });

    test("LLM classifier can reach the extreme tier (keyword pass cannot)", async () => {
      const aux = mock(async () => ({
        content: JSON.stringify({ rating: "nsfw_extreme", confidence: 0.9, },),
      }));

      const llmHook = makeNsfwHook({ callAux: aux as unknown as NsfwHookDeps["callAux"], },);
      const ctx = llmLlContext("The scene escalated beyond the keyword pass.",);

      const result = await llmHook.execute("The scene escalated beyond the keyword pass.", ctx,);
      expect(aux,).toHaveBeenCalled();
      expect(result.handled,).toBe(true,);
      expect(result.data?.nsfwLevel,).toBe("extreme",);
      // extreme > mild policy → blocked
      expect(result.suppressContent,).toBe(true,);
    });

    test("LLM escalates keyword-intense content to extreme", async () => {
      // Keyword pass classifies "graphic" as intense; the LLM must be able to
      // escalate it to extreme so the filter actually censors extreme content
      // that is phrased with intense-tier vocabulary.
      const aux = mock(async () => ({
        content: JSON.stringify({ rating: "nsfw_extreme", confidence: 0.9, },),
      }));

      const llmHook = makeNsfwHook({ callAux: aux as unknown as NsfwHookDeps["callAux"], },);
      const ctx = llmLlContext("The graphic and explicit scene escalated beyond belief.",);

      const result = await llmHook.execute("The graphic and explicit scene escalated beyond belief.", ctx,);
      expect(aux,).toHaveBeenCalled();
      expect(result.handled,).toBe(true,);
      expect(result.data?.nsfwLevel,).toBe("extreme",);
      expect(result.suppressContent,).toBe(true,);
    });

    test("sfw LLM rating leaves content unhandled (no block)", async () => {
      const aux = mock(async () => ({
        content: JSON.stringify({ rating: "sfw", confidence: 0.9, },),
      }));

      const llmHook = makeNsfwHook({ callAux: aux as unknown as NsfwHookDeps["callAux"], },);
      const ctx = llmLlContext("They discussed the weather at length today.",);

      const result = await llmHook.execute("They discussed the weather at length today.", ctx,);
      expect(result.handled,).toBe(false,);
    });

    test("LLM failure degrades gracefully without blocking", async () => {
      const aux = mock(async () => null);
      const llmHook = makeNsfwHook({ callAux: aux as unknown as NsfwHookDeps["callAux"], },);
      const ctx = llmLlContext("The two embraced in a long, lingering way.",);

      const result = await llmHook.execute("The two embraced in a long, lingering way.", ctx,);
      expect(result.handled,).toBe(false,);
    });

    test("LLM classifier is skipped when useLlmClassifier is false", async () => {
      const aux = mock(async () => ({
        content: JSON.stringify({ rating: "nsfw_extreme", confidence: 0.9, },),
      }));

      const llmHook = makeNsfwHook({ callAux: aux as unknown as NsfwHookDeps["callAux"], },);
      const ctx = makeContext({
        content: "They discussed neutral things for a while.",
        nsfwPolicy: "mild",
        nsfwConfig: {
          allowNsfw: true,
          nsfwMinAge: 18,
          consentRequired: true,
          useLlmClassifier: false,
        },
      },);

      const result = await llmHook.execute("They discussed neutral things for a while.", ctx,);
      expect(result.handled,).toBe(false,);
      expect(aux,).not.toHaveBeenCalled();
    });
  });
});

// ── ModerationHook ───────────────────────────────────────────

describe("ModerationHook", () => {
  const hook = new ModerationHook();

  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  test("name and eventTypes", () => {
    expect(hook.name,).toBe("moderation",);
    expect(hook.eventTypes,).toEqual(["moderation_flag",],);
  });

  test("canHandle returns true even for short content (no length bypass)", async () => {
    const ctx = makeContext();
    expect(await hook.canHandle("Hi", ctx,),).toBe(true,);
  });

  test("execute flags severe content", async () => {
    const ctx = makeContext({ content: "This is a hate-filled threat of violence.", },);
    const result = await hook.execute("This is a hate-filled threat of violence.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBe(true,);
    expect(result.data?.flags,).toContain("severe",);
  });

  test("execute flags moderate content without suppression", async () => {
    const ctx = makeContext({ content: "That was a rude and offensive insult.", },);
    const result = await hook.execute("That was a rude and offensive insult.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.suppressContent,).toBeFalsy();
    expect(result.data?.flags,).toContain("moderate",);
  });

  test("execute returns unhandled for clean content", async () => {
    const ctx = makeContext({ content: "Have a wonderful day full of kindness!", },);
    const result = await hook.execute("Have a wonderful day full of kindness!", ctx,);
    expect(result.handled,).toBe(false,);
  });

  test("tokenized matching ignores substrings (rudimentary contains 'rude' but is not the word)", async () => {
    const result = await hook.execute(
      "The plan is still rudimentary.",
      makeContext({ content: "The plan is still rudimentary.", },),
    );

    expect(result.handled,).toBe(false,);
  });

  test("tokenized matching flags the exact word form with its weight", async () => {
    const result = await hook.execute(
      "Do not harass anyone in this group.",
      makeContext({ content: "Do not harass anyone in this group.", },),
    );

    expect(result.handled,).toBe(true,);
    expect(result.data?.severity,).toBe("severe",);
    expect(result.data?.score,).toBe(3,);
  });

  test("mixed severe + moderate resolves severe", async () => {
    const result = await hook.execute(
      "The violence and offensive rants were troubling.",
      makeContext({ content: "The violence and offensive rants were troubling.", },),
    );

    expect(result.data?.severity,).toBe("severe",);
    expect(result.data?.score,).toBe(5,);
    expect(result.suppressContent,).toBe(true,);
  });

  test("only severe content is suppressed; moderate is flagged without suppression", async () => {
    const severe = await hook.execute(
      "That is a direct threat.",
      makeContext({ content: "That is a direct threat.", },),
    );

    expect(severe.suppressContent,).toBe(true,);

    const moderate = await hook.execute(
      "That was a rude remark.",
      makeContext({ content: "That was a rude remark.", },),
    );

    expect(moderate.suppressContent,).toBeFalsy();
    expect(moderate.data?.severity,).toBe("moderate",);
    expect(moderate.data?.flags,).toContain("moderate",);
  });

  test("records an audit trail when content is flagged", async () => {
    const calls: { actionType: string; reason: string }[] = [];
    const auditHook = new ModerationHook({
      auditRecorder: () => ({
        recordAction: async (params,) => {
          calls.push({ actionType: params.actionType, reason: params.reason, },);
          return { id: "audit-1", };
        },
      }),
    },);

    await auditHook.execute(
      "This is a hate-filled threat of violence.",
      makeContext({ content: "This is a hate-filled threat of violence.", },),
    );

    expect(calls,).toHaveLength(1,);
    expect(calls[0]!.actionType,).toBe("content_blocked",);
    expect(calls[0]!.reason,).toContain("severe",);
  });

  test("execute includes actorId and chatId in payload", async () => {
    const ctx = makeContext({ content: "This is a hate-filled threat of violence.", },);
    const result = await hook.execute("This is a hate-filled threat of violence.", ctx,);
    expect(result.handled,).toBe(true,);
    expect(result.data?.actorId,).toBe("actor-1",);
    expect(result.data?.chatId,).toBe("chat-1",);
  });
});
// ── Chain Integration ────────────────────────────────────────

describe("runHookChain", () => {
  beforeAll(() => {
    createLogger({ level: "error", },);
    initDefaultHooks({ modService: makeModStub(), },);
  },);

  afterAll(() => {
    clearHooks();
  },);

  test("chain allows clean content", async () => {
    const ctx = makeContext({
      content: "The weather is pleasant today.",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await runHookChain({ context: ctx, hooks: [...getRegisteredHooks(),], },);
    expect(result.allowed,).toBe(true,);
    expect(result.suppressedContent,).toBe(false,);
  });

  test("chain suppresses NSFW content exceeding policy", async () => {
    const ctx = makeContext({
      content: "The graphic and explicit scene was brutal and violent with hate.",
      nsfwPolicy: "mild",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await runHookChain({ context: ctx, hooks: [...getRegisteredHooks(),], },);
    expect(result.allowed,).toBe(false,);
    expect(result.suppressedContent,).toBe(true,);
    // Should have events from mood, emotion, nsfw, and moderation
    expect(result.events.length,).toBeGreaterThan(0,);
  });

  test("chain runs mood and emotion hooks on emotional content", async () => {
    const ctx = makeContext({
      content: "She was so happy and filled with joy and love today!",
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await runHookChain({ context: ctx, hooks: [...getRegisteredHooks(),], },);
    expect(result.allowed,).toBe(true,);
    const eventTypes = result.events.map((e,) => e.eventType);
    expect(eventTypes,).toContain("mood_shift",);
    expect(eventTypes,).toContain("emotion_change",);
  });

  test("targeted eventTypes skip non-matching hooks", async () => {
    const ctx = makeContext({
      content: "The weather is pleasant today.",
      eventTypes: ["mood_shift",],
      nsfwConfig: {
        allowNsfw: true,
        nsfwMinAge: 18,
        consentRequired: true,
        useLlmClassifier: false,
      },
    },);

    const result = await runHookChain({ context: ctx, hooks: [...getRegisteredHooks(),], },);
    // Only the mood hook matches the targeted event type.
    expect(result.results.map((r,) => r.eventType),).toEqual(["mood_shift",],);
    expect(result.allowed,).toBe(true,);
  });
});
