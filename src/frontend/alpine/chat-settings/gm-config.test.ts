import { describe, expect, test, } from "bun:test";
import { GM_CONFIG_PRESENTATION_KEYS as SERVER_GM_CONFIG_PRESENTATION_KEYS, } from "../../../chat/service/access";
import type { GmConfig, } from "../types";
import {
  buildActorModels,
  buildGmConfig,
  DEFAULT_AVATAR_BUBBLE_GAP,
  type GmSettingsFields,
  MAX_AVATAR_BUBBLE_GAP,
  parseAvatarBubbleGap,
  readGmSettings,
  setStoryPaused,
} from "./gm-config";
import {
  buildChatPin,
  chatPinTosBlocked,
  GM_CONFIG_PRESENTATION_KEYS,
  isChatPinRestricted,
  isChatPinTosNoticeVisible,
  presentationGmConfig,
} from "./gm-config-presentation";
import {
  ASSISTANT_TUNING_DEFAULTS,
  clampAssistantMaxTokens,
  clampAssistantTemperature,
  effectiveAssistantParams,
  readAssistantTuning,
} from "./gm-config-tuning";

const fullFields = {
  assistantRole: "gm",
  vnEnabled: true,
  vnLayout: "split",
  vnTypewriter: false,
  vnTypewriterSpeed: 60,
  vnTransition: "dissolve",
  vnAutoAdvance: true,
  vnChoicesEnabled: true,
  imageScaling: "cover",
  autoAdvanceDelay: 9,
  dialogueBoxOpacity: 0.9,
  portraitSize: 50,
  splitRatio: 55,
  avatarBubbleGap: 20,
  gmType: "hybrid",
  gmHumanActorId: "actor-7",
  gmEscalationThreshold: 0.8,
  gmModel: "glm-5",
  gmProvider: "zai",
  chatPinProvider: "pin-prov",
  chatPinModel: "pin-model",
  gmTemperature: 0.3,
  gmMaxTokens: 4096,
  assistantTemperature: 1.2,
  assistantMaxTokens: 3000,
  responseLengthPreset: "custom",
  responseLengthCustom: 777,
  outputStylePreset: "noir",
  outputStyleIntensity: 0.9,
  outputStylePov: "",
  outputStyleVerbosity: "",
  carriageEnabled: true,
} as const;

describe("parseAvatarBubbleGap", () => {
  test("defaults when missing", () => {
    expect(parseAvatarBubbleGap(undefined,),).toBe(DEFAULT_AVATAR_BUBBLE_GAP,);
    expect(parseAvatarBubbleGap(null,),).toBe(DEFAULT_AVATAR_BUBBLE_GAP,);
    expect(parseAvatarBubbleGap("",),).toBe(DEFAULT_AVATAR_BUBBLE_GAP,);
  });

  test("defaults when invalid", () => {
    expect(parseAvatarBubbleGap("abc",),).toBe(DEFAULT_AVATAR_BUBBLE_GAP,);
    expect(parseAvatarBubbleGap(Number.NaN,),).toBe(DEFAULT_AVATAR_BUBBLE_GAP,);
    expect(parseAvatarBubbleGap(Number.POSITIVE_INFINITY,),).toBe(DEFAULT_AVATAR_BUBBLE_GAP,);
  });

  test("clamps to 0..32 and rounds", () => {
    expect(parseAvatarBubbleGap(-5,),).toBe(0,);
    expect(parseAvatarBubbleGap(40,),).toBe(MAX_AVATAR_BUBBLE_GAP,);
    expect(parseAvatarBubbleGap("8",),).toBe(8,);
    expect(parseAvatarBubbleGap(7.6,),).toBe(8,);
  });
});

describe("readGmSettings", () => {
  test("returns safe defaults for an empty config", () => {
    expect(readGmSettings({},),).toEqual({
      assistantRole: "off",
      vnEnabled: false,
      vnLayout: "overlay",
      vnTypewriter: true,
      vnTypewriterSpeed: 30,
      vnTransition: "fade",
      vnAutoAdvance: false,
      vnChoicesEnabled: false,
      imageScaling: "auto",
      autoAdvanceDelay: 5,
      dialogueBoxOpacity: 0.75,
      portraitSize: 35,
      splitRatio: 40,
      avatarBubbleGap: 12,
      gmType: "llm",
      gmHumanActorId: "",
      gmEscalationThreshold: 0.5,
      gmModel: "",
      gmProvider: "",
      chatPinProvider: "",
      chatPinModel: "",
      gmTemperature: 0.7,
      gmMaxTokens: 2000,
      assistantTemperature: null,
      assistantMaxTokens: null,
      responseLengthPreset: "medium",
      responseLengthCustom: 1000,
      outputStylePreset: "",
      outputStyleIntensity: 0.5,
      outputStylePov: "",
      outputStyleVerbosity: "",
      carriageEnabled: false,
    },);
  });

  test("renderingOverride drives VN enablement over the legacy flag", () => {
    expect(readGmSettings({ renderingOverride: "visual_novel", visualNovel: false, },).vnEnabled,).toBe(true,);
    expect(readGmSettings({ renderingOverride: null, visualNovel: true, },).vnEnabled,).toBe(true,);
    expect(readGmSettings({ renderingOverride: null, },).vnEnabled,).toBe(false,);
    expect(readGmSettings({ renderingOverride: "chat_bubble" as never, visualNovel: true, },).vnEnabled,).toBe(false,);
  });

  test("reads every explicit field", () => {
    const config = {
      assistantRole: "helper",
      renderingOverride: "visual_novel",
      vnLayout: "below",
      vnTypewriter: false,
      vnTypewriterSpeed: 10,
      vnTransition: "slide",
      vnAutoAdvance: true,
      vnChoicesEnabled: true,
      vnImageScaling: "fill",
      vnAutoAdvanceDelay: 2,
      vnDialogueBoxOpacity: 0.5,
      vnPortraitSize: 25,
      vnSplitRatio: 60,
      vnAvatarBubbleGap: 18,
      type: "human",
      humanGM: { actorId: "a9", notifications: true, },
      escalationThreshold: 0.2,
      llmConfig: { model: "m", provider: "p", systemPrompt: "", temperature: 1, maxTokens: 100, },
      assistantTuning: { temperature: 1.5, maxTokens: 1500, },
      responseLengthPreset: "short",
      responseLengthCustom: 42,
      outputStyle: { preset: "noir", intensity: 1, pov: "first", verbosity: "terse", },
      carriageEnabled: true,
    } as GmConfig;

    const fields = readGmSettings(config,);
    expect(fields.assistantRole,).toBe("helper",);
    expect(fields.vnLayout,).toBe("below",);
    expect(fields.gmType,).toBe("human",);
    expect(fields.avatarBubbleGap,).toBe(18,);
    expect(fields.gmHumanActorId,).toBe("a9",);
    expect(fields.gmModel,).toBe("m",);
    expect(fields.assistantTemperature,).toBe(1.5,);
    expect(fields.assistantMaxTokens,).toBe(1500,);
    expect(fields.responseLengthPreset,).toBe("short",);
    expect(fields.outputStylePreset,).toBe("noir",);
    expect(fields.outputStyleIntensity,).toBe(1,);
    expect(fields.outputStylePov,).toBe("first",);
    expect(fields.outputStyleVerbosity,).toBe("terse",);
    expect(fields.carriageEnabled,).toBe(true,);
  });
});

describe("buildGmConfig", () => {
  test("hybrid + VN config persists every section", () => {
    const existing = { systemPromptCarry: "keep-me", llmConfig: { old: true, }, } as unknown as GmConfig;
    const out = buildGmConfig(existing, fullFields, { a1: { model: " m1 ", provider: " p1 ", }, },);
    expect(out.systemPromptCarry,).toBe("keep-me",);
    expect(out.renderingOverride,).toBe("visual_novel",);
    expect(out.type,).toBe("hybrid",);
    expect(out.humanGM,).toEqual({ actorId: "actor-7", notifications: true, },);
    expect(out.escalationThreshold,).toBe(0.8,);
    expect(out.llmConfig,).toEqual({
      model: "glm-5",
      provider: "zai",
      systemPrompt: "",
      temperature: 0.3,
      maxTokens: 4096,
    },);

    expect(out.actorModels,).toEqual({ a1: { model: "m1", provider: "p1", }, },);
    expect(out.responseLengthPreset,).toBe("custom",);
    expect(out.responseLengthCustom,).toBe(777,);
    expect(out.outputStyle,).toEqual({ preset: "noir", intensity: 0.9, },);
    expect(out.carriageEnabled,).toBe(true,);
    expect(out.assistantTuning,).toEqual({ temperature: 1.2, maxTokens: 3000, },);
  });

  test("omits output-style pov and verbosity valves (persisted through gm-guidance route)", () => {
    const fields: GmSettingsFields = {
      ...fullFields,
      outputStylePov: "first",
      outputStyleVerbosity: "lush",
    };

    const out = buildGmConfig({}, fields, {},);
    expect(out.outputStyle,).toEqual({ preset: "noir", intensity: 0.9, },);
  });

  test("llm-only config prunes human GM, escalation and custom length", () => {
    const fields: GmSettingsFields = {
      ...fullFields,
      gmType: "llm",
      responseLengthPreset: "long",
      outputStylePreset: "",
      carriageEnabled: false,
      vnEnabled: false,
    };

    const out = buildGmConfig({}, fields, {},);
    expect(out.renderingOverride,).toBeNull();
    expect("humanGM" in out,).toBe(false,);
    expect("escalationThreshold" in out,).toBe(false,);
    expect("responseLengthCustom" in out,).toBe(false,);
    expect("outputStyle" in out,).toBe(false,);
    expect("carriageEnabled" in out,).toBe(false,);
    // Tuning is orthogonal to the GM sections — it survives GM pruning.
    expect(out.assistantTuning,).toEqual({ temperature: 1.2, maxTokens: 3000, },);
  });

  test("a blank model deletes llmConfig even when the old config had one", () => {
    const fields = { ...fullFields, gmModel: "   ", };
    const existing = { llmConfig: { model: "old", }, } as unknown as GmConfig;
    const out = buildGmConfig(existing, fields, {},);
    expect("llmConfig" in out,).toBe(false,);
  });

  test("human GM config keeps the actor but drops the escalation threshold", () => {
    const fields: GmSettingsFields = { ...fullFields, gmType: "human", };
    const out = buildGmConfig({}, fields, {},);
    expect(out.humanGM,).toEqual({ actorId: "actor-7", notifications: true, },);
    expect("escalationThreshold" in out,).toBe(false,);
  });

  test("blank actor models are pruned; all-blank removes the section", () => {
    const fields = { ...fullFields, };
    const out = buildGmConfig({}, fields, {
      keep: { model: "m", provider: "", },
      blank: { model: "  ", provider: "p", },
    },);

    expect(out.actorModels,).toEqual({ keep: { model: "m", provider: "", }, },);
    const none = buildGmConfig({}, fields, { blank: { model: "", provider: "p", }, },);
    expect("actorModels" in none,).toBe(false,);
  });
});

describe("chat pin", () => {
  test("load populates pin fields from top-level gm_config provider/model", () => {
    const fields = readGmSettings({ provider: "pin-prov", model: "pin-model", },);
    expect(fields.chatPinProvider,).toBe("pin-prov",);
    expect(fields.chatPinModel,).toBe("pin-model",);
    // Distinct from the GM llmConfig provider/model.
    expect(fields.gmProvider,).toBe("",);
    expect(fields.gmModel,).toBe("",);
  });

  test("buildChatPin trims a set pin", () => {
    expect(buildChatPin({ chatPinProvider: "  prov-x  ", chatPinModel: " model-y ", },),).toEqual({
      provider: "prov-x",
      model: "model-y",
    },);
  });

  test("buildChatPin clears to nulls when blank (Auto)", () => {
    expect(buildChatPin({ chatPinProvider: "", chatPinModel: "   ", },),).toEqual({
      provider: null,
      model: null,
    },);
  });

  test("buildGmConfig writes the trimmed pin into the blob and it round-trips", () => {
    const existing = { provider: "old-p", model: "old-m", modelId: "old-id", } as unknown as GmConfig;
    const fields = { ...fullFields, chatPinProvider: "  prov-x  ", chatPinModel: " model-y ", };
    const out = buildGmConfig(existing, fields, {},);
    expect(out.provider,).toBe("prov-x",);
    expect(out.model,).toBe("model-y",);
    expect("modelId" in out,).toBe(false,);
    const roundTripped = readGmSettings(out as unknown as GmConfig,);
    expect(roundTripped.chatPinProvider,).toBe("prov-x",);
    expect(roundTripped.chatPinModel,).toBe("model-y",);
  });

  test("buildGmConfig prunes provider/model/modelId from the blob when cleared", () => {
    const existing = { provider: "old-p", model: "old-m", modelId: "old-id", } as unknown as GmConfig;
    const fields = { ...fullFields, chatPinProvider: "  ", chatPinModel: "", };
    const out = buildGmConfig(existing, fields, {},);
    expect("provider" in out,).toBe(false,);
    expect("model" in out,).toBe(false,);
    expect("modelId" in out,).toBe(false,);
  });

  test("provider/model survive the presentation round trip (online-safe keys)", () => {
    const out = presentationGmConfig({ provider: "pin-prov", model: "pin-model", },);
    expect(out,).toEqual({ provider: "pin-prov", model: "pin-model", },);
  });
});

describe("chat pin ToS click-through", () => {
  test("restricted flavor pin warns and blocks save until acknowledged", () => {
    expect(isChatPinRestricted("codex",),).toBe(true,);
    expect(isChatPinRestricted(" cursor ",),).toBe(true,);
    expect(chatPinTosBlocked("codex", false,),).toBe(true,);
    expect(chatPinTosBlocked("codex", true,),).toBe(false,);
  });

  test("unrestricted, blank, and unknown instance pins never warn or block", () => {
    expect(isChatPinRestricted("omp",),).toBe(false,);
    expect(isChatPinRestricted("",),).toBe(false,);
    expect(isChatPinRestricted("   ",),).toBe(false,);
    expect(isChatPinRestricted("my-instance",),).toBe(false,);
    expect(chatPinTosBlocked("omp", false,),).toBe(false,);
    expect(chatPinTosBlocked("", false,),).toBe(false,);
  });

  test("server verdict warns for profile-named pins and overrides flavor defaults", () => {
    expect(isChatPinRestricted("codex-sub", "coding-plan-restricted",),).toBe(true,);
    expect(chatPinTosBlocked("codex-sub", false, "coding-plan-restricted",),).toBe(true,);
    expect(chatPinTosBlocked("codex-sub", true, "coding-plan-restricted",),).toBe(false,);
    expect(isChatPinRestricted("codex", "unrestricted-api",),).toBe(false,);
    expect(isChatPinRestricted("codex", null,),).toBe(true,);
  });

  test("a denied use blocks even with the click-through and the stored ack", () => {
    const uses = [
      { use: "chat", verdict: "denied", acknowledged: true, },
      { use: "agentic-tool-use", verdict: "allowed", acknowledged: false, },
    ];

    expect(isChatPinRestricted("pin-prov", "coding-plan-restricted", uses,),).toBe(true,);
    expect(chatPinTosBlocked("pin-prov", true, "coding-plan-restricted", uses,),).toBe(true,);
  });

  test("an acknowledged unknown use warns but proceeds; allowed-only rows do not warn", () => {
    const acked = [{ use: "chat", verdict: "unknown", acknowledged: true, },];
    expect(isChatPinRestricted("pin-prov", "coding-plan-restricted", acked,),).toBe(false,);
    expect(chatPinTosBlocked("pin-prov", false, "coding-plan-restricted", acked,),).toBe(false,);
    expect(isChatPinTosNoticeVisible("pin-prov", "coding-plan-restricted", acked,),).toBe(true,);

    const allowed = [{ use: "chat", verdict: "allowed", acknowledged: false, },];
    expect(isChatPinRestricted("pin-prov", "coding-plan-restricted", allowed,),).toBe(false,);
    expect(isChatPinTosNoticeVisible("pin-prov", "coding-plan-restricted", allowed,),).toBe(false,);
  });

  test("an unacknowledged unknown use blocks until the click-through", () => {
    const uses = [{ use: "roleplay", verdict: "unknown", acknowledged: false, },];
    expect(chatPinTosBlocked("pin-prov", false, "coding-plan-restricted", uses,),).toBe(true,);
    expect(chatPinTosBlocked("pin-prov", true, "coding-plan-restricted", uses,),).toBe(false,);
  });
});

describe("buildActorModels", () => {
  test("trims values and drops blank models", () => {
    expect(buildActorModels({
      a: { model: " m ", provider: " p ", },
      b: { model: " ", provider: "p", },
      c: { model: "m2", provider: undefined as unknown as string, },
    },),).toEqual({
      a: { model: "m", provider: "p", },
      c: { model: "m2", provider: "", },
    },);
  });
});

describe("presentationGmConfig", () => {
  test("keeps only defined presentation keys", () => {
    const out = presentationGmConfig({
      renderingOverride: "visual_novel",
      vnLayout: undefined,
      type: "llm", // not a presentation key — must be dropped
      llmConfig: { model: "m", },
      responseLengthPreset: "long",
      carriageEnabled: true,
    },);

    expect(out,).toEqual({
      renderingOverride: "visual_novel",
      responseLengthPreset: "long",
      carriageEnabled: true,
    },);

    expect(Object.keys(out,).every((k,) => (GM_CONFIG_PRESENTATION_KEYS as readonly string[]).includes(k,)),).toBe(
      true,
    );
  });

  test("returns an empty object for an empty or foreign blob", () => {
    expect(presentationGmConfig({},),).toEqual({},);
    expect(presentationGmConfig({ type: "human", },),).toEqual({},);
  });

  // vnChoicesEnabled is allowlisted on both sides. A one-sided edit is the
  // failure this catches: the frontend would forward a key the backend 409s on,
  // and the flag would silently never save.
  test("the frontend allowlist matches the backend allowlist exactly", () => {
    expect([...GM_CONFIG_PRESENTATION_KEYS,].sort(),).toEqual([...SERVER_GM_CONFIG_PRESENTATION_KEYS,].sort(),);
  });

  test("vnChoicesEnabled survives the presentation round trip", () => {
    const out = presentationGmConfig({ vnChoicesEnabled: true, },);
    expect(out,).toEqual({ vnChoicesEnabled: true, },);
  });

  test("vnChoicesEnabled survives buildGmConfig → readGmSettings", () => {
    const base = readGmSettings({},);
    const built = buildGmConfig({}, { ...base, vnChoicesEnabled: true, }, {},);
    expect(built.vnChoicesEnabled,).toBe(true,);
    expect(readGmSettings(built,).vnChoicesEnabled,).toBe(true,);
  });

  test("vnChoicesEnabled defaults to off for a chat that never set it", () => {
    expect(readGmSettings({},).vnChoicesEnabled,).toBe(false,);
  });
});

describe("setStoryPaused", () => {
  test("sets isPaused on existing valid JSON", () => {
    const chat = { story_state: '{"hp":10,"isPaused":false}', };
    setStoryPaused(chat, true,);
    expect(JSON.parse(chat.story_state!,),).toEqual({ hp: 10, isPaused: true, },);
  });

  test("recovers with a fresh blob when the stored JSON is damaged", () => {
    const chat = { story_state: "{not json", };
    setStoryPaused(chat, true,);
    // jsonParseOr falls back to {}, so the damaged state is replaced by a
    // minimal valid story state rather than corrupt output.
    expect(JSON.parse(chat.story_state!,),).toEqual({ isPaused: true, },);
  });

  test("creates a fresh story state when absent", () => {
    const chat: { story_state?: string } = {};
    setStoryPaused(chat, true,);
    expect(JSON.parse(chat.story_state!,),).toEqual({ isPaused: true, },);
    setStoryPaused(chat, false,);
    expect(JSON.parse(chat.story_state!,),).toEqual({ isPaused: false, },);
  });
});

describe("clampAssistantTemperature", () => {
  test("accepts the 0-2 range inclusive", () => {
    expect(clampAssistantTemperature(0,),).toBe(0,);
    expect(clampAssistantTemperature(2,),).toBe(2,);
    expect(clampAssistantTemperature(1.2,),).toBe(1.2,);
  });

  test("rejects out-of-range and non-numeric input", () => {
    expect(clampAssistantTemperature(-0.1,),).toBeNull();
    expect(clampAssistantTemperature(2.1,),).toBeNull();
    expect(clampAssistantTemperature(Number.NaN,),).toBeNull();
    expect(clampAssistantTemperature("hot",),).toBeNull();
    expect(clampAssistantTemperature(null,),).toBeNull();
  });
});

describe("clampAssistantMaxTokens", () => {
  test("accepts positive ints", () => {
    expect(clampAssistantMaxTokens(1,),).toBe(1,);
    expect(clampAssistantMaxTokens(3000,),).toBe(3000,);
  });

  test("rejects zero, negatives, fractions and non-numbers", () => {
    expect(clampAssistantMaxTokens(0,),).toBeNull();
    expect(clampAssistantMaxTokens(-5,),).toBeNull();
    expect(clampAssistantMaxTokens(1.5,),).toBeNull();
    expect(clampAssistantMaxTokens("3000",),).toBeNull();
  });
});

describe("readAssistantTuning", () => {
  test("degrades to nulls for missing or invalid blobs", () => {
    expect(readAssistantTuning({},),).toEqual({ temperature: null, maxTokens: null, },);
    expect(readAssistantTuning({ assistantTuning: "hot", } as unknown as GmConfig,),).toEqual({
      temperature: null,
      maxTokens: null,
    },);

    expect(
      readAssistantTuning({ assistantTuning: { temperature: 9, maxTokens: -1, }, } as unknown as GmConfig,),
    ).toEqual({ temperature: null, maxTokens: null, },);
  });

  test("keeps a partial override (one side null)", () => {
    expect(readAssistantTuning({ assistantTuning: { temperature: 1.5, }, } as unknown as GmConfig,),).toEqual({
      temperature: 1.5,
      maxTokens: null,
    },);
  });
});

describe("effectiveAssistantParams", () => {
  test("override wins, server defaults fill the gaps", () => {
    expect(effectiveAssistantParams({ temperature: null, maxTokens: null, },),).toEqual({
      temperature: ASSISTANT_TUNING_DEFAULTS.temperature,
      maxTokens: ASSISTANT_TUNING_DEFAULTS.maxTokens,
    },);

    expect(effectiveAssistantParams({ temperature: 0.2, maxTokens: null, },),).toEqual({
      temperature: 0.2,
      maxTokens: ASSISTANT_TUNING_DEFAULTS.maxTokens,
    },);
  });
});

describe("assistantTuning round-trip", () => {
  test("build output reads back through readGmSettings", () => {
    const out = buildGmConfig({}, fullFields, {},);
    const fields = readGmSettings(out as unknown as GmConfig,);
    expect(fields.assistantTemperature,).toBe(1.2,);
    expect(fields.assistantMaxTokens,).toBe(3000,);
  });

  test("null fields prune a previously persisted override", () => {
    const seeded = buildGmConfig({}, fullFields, {},);
    const cleared = buildGmConfig(seeded as unknown as GmConfig, {
      ...fullFields,
      assistantTemperature: null,
      assistantMaxTokens: null,
    }, {},);

    expect("assistantTuning" in cleared,).toBe(false,);
  });

  test("out-of-range fields are dropped instead of persisted", () => {
    const out = buildGmConfig({}, { ...fullFields, assistantTemperature: 9, assistantMaxTokens: -4, }, {},);
    expect("assistantTuning" in out,).toBe(false,);
  });
});
