// src/config/templates-loader.test.ts — Tests for template config loader

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import type {
  AvatarTemplateConfig,
  CharacterTemplateConfig,
  ImageEditTemplateConfig,
  LlmTemplateConfig,
  SdTemplateConfig,
} from "./sections/templates";
import {
  findTemplateFiles,
  loadTemplateConfig,
  mergeAvatarConfig,
  mergeCharacterConfig,
  mergeImageEditConfig,
  mergeLlmConfig,
  mergeSdConfig,
} from "./templates-loader";

// ── Test Helpers ────────────────────────────────────────────

let TEST_DIR: string;

/** */
function setupTestDir() {
  if (TEST_DIR !== undefined && existsSync(TEST_DIR,)) {
    rmSync(TEST_DIR, { recursive: true, },);
  }

  TEST_DIR = mkdtempSync(path.join(tmpdir(), "templates-loader-test-",),);
  mkdirSync(path.join(TEST_DIR, "configs", "templates",), { recursive: true, },);
}

/** */
function teardownTestDir() {
  if (TEST_DIR !== undefined && existsSync(TEST_DIR,)) {
    rmSync(TEST_DIR, { recursive: true, },);
  }
}

/**
 * @param name
 * @param content
 */
function writeTemplateFile(name: string, content: string,) {
  writeFileSync(path.join(TEST_DIR, "configs", "templates", name,), content,);
}

// ── Merge Strategy Tests ────────────────────────────────────

describe("mergeLlmConfig", () => {
  test("extend adds new prompts but keeps base values on conflict", () => {
    const base: LlmTemplateConfig = {
      merge: "extend",
      systemPrompts: {
        chat: "base chat",
        summarize: "base summarize",
        imagePrompt: "base image",
        ooc: "base ooc",
      },
      chatFormats: {},
    };

    const override: Partial<LlmTemplateConfig> = {
      systemPrompts: {
        chat: "override chat",
        custom: "new prompt",
      },
    };

    const result = mergeLlmConfig(base, override, "extend",);
    // existing key keeps its base value (base wins)
    expect(result.systemPrompts.chat,).toBe("base chat",);
    // new key is added
    expect(result.systemPrompts.custom,).toBe("new prompt",);
    // unrelated base keys survive
    expect(result.systemPrompts.ooc,).toBe("base ooc",);
  });

  test("replace wipes all defaults", () => {
    const base: LlmTemplateConfig = {
      merge: "extend",
      systemPrompts: {
        chat: "base chat",
        summarize: "base summarize",
        imagePrompt: "base image",
        ooc: "base ooc",
      },
      chatFormats: {},
    };

    const override: Partial<LlmTemplateConfig> = {
      systemPrompts: {
        chat: "new only",
        summarize: "new only",
        imagePrompt: "new only",
        ooc: "new only",
      },
    };

    const result = mergeLlmConfig(base, override, "replace",);
    expect(result.systemPrompts.chat,).toBe("new only",);
    expect(result.systemPrompts,).not.toHaveProperty("custom",);
  });

  test("override deep merges fields", () => {
    const base: LlmTemplateConfig = {
      merge: "extend",
      systemPrompts: {
        chat: "base chat",
        summarize: "base summarize",
        imagePrompt: "base image",
        ooc: "base ooc",
      },
      chatFormats: {
        alpaca: {
          system: "base system",
          user: "base user",
          assistant: "base assistant",
        },
      },
    };

    const override: Partial<LlmTemplateConfig> = {
      chatFormats: {
        chatml: {
          system: "new system",
          user: "new user",
          assistant: "new assistant",
        },
      },
    };

    const result = mergeLlmConfig(base, override, "override",);
    expect(result.chatFormats.alpaca,).toBeDefined();
    expect(result.chatFormats.chatml,).toBeDefined();
  });
});

describe("mergeSdConfig", () => {
  test("extend adds new profiles", () => {
    const base: SdTemplateConfig = {
      merge: "extend",
      profiles: {},
      modelMatching: [],
    };

    const override: Partial<SdTemplateConfig> = {
      profiles: {
        custom: {
          id: "custom",
          name: "Custom",
          families: ["custom",],
          promptFormat: "natural",
          maxTokenHint: 300,
          defaults: { cfgScale: 7, steps: 25, sampler: "euler", },
        },
      },
      modelMatching: [{ pattern: "custom", profileId: "custom", },],
    };

    const result = mergeSdConfig(base, override, "extend",);
    expect(result.profiles.custom,).toBeDefined();
    expect(result.modelMatching,).toHaveLength(1,);
  });

  test("replace wipes all defaults", () => {
    const base: SdTemplateConfig = {
      merge: "extend",
      profiles: {
        existing: {
          id: "existing",
          name: "Existing",
          families: ["sd1",],
          promptFormat: "tags",
          maxTokenHint: 75,
          defaults: { cfgScale: 7, steps: 25, sampler: "euler", },
        },
      },
      modelMatching: [{ pattern: "sd1", profileId: "existing", },],
    };

    const override: Partial<SdTemplateConfig> = {
      profiles: {
        new: {
          id: "new",
          name: "New",
          families: ["custom",],
          promptFormat: "natural",
          maxTokenHint: 300,
          defaults: { cfgScale: 7, steps: 25, sampler: "euler", },
        },
      },
    };

    const result = mergeSdConfig(base, override, "replace",);
    expect(result.profiles.existing,).toBeUndefined();
    expect(result.profiles.new,).toBeDefined();
  });
});

describe("mergeAvatarConfig", () => {
  test("extend adds new emotions", () => {
    const base: AvatarTemplateConfig = {
      merge: "extend",
      emotions: {
        happy: { asset: "happy.png", intent: "smiles", },
      },
      intentPatterns: [],
    };

    const override: Partial<AvatarTemplateConfig> = {
      emotions: {
        sad: { asset: "sad.png", intent: "frowns", },
      },
      intentPatterns: [{ pattern: "cry", emotion: "sad", },],
    };

    const result = mergeAvatarConfig(base, override, "extend",);
    expect(result.emotions.happy,).toBeDefined();
    expect(result.emotions.sad,).toBeDefined();
    expect(result.intentPatterns,).toHaveLength(1,);
  });

  test("replace wipes all emotions", () => {
    const base: AvatarTemplateConfig = {
      merge: "extend",
      emotions: {
        happy: { asset: "happy.png", intent: "smiles", },
      },
      intentPatterns: [{ pattern: "smile", emotion: "happy", },],
    };

    const override: Partial<AvatarTemplateConfig> = {
      emotions: {
        custom: { asset: "custom.png", intent: "custom", },
      },
    };

    const result = mergeAvatarConfig(base, override, "replace",);
    expect(result.emotions.happy,).toBeUndefined();
    expect(result.emotions.custom,).toBeDefined();
    expect(result.intentPatterns,).toHaveLength(0,);
  });

  test("extend keeps base emotion on key conflict and dedups intent patterns", () => {
    // The extend branch must agree with expandAvatarConfig: base emotion wins
    // on a key conflict, and intent patterns append with (pattern, emotion)
    // dedup instead of blindly concatenating.
    const base: AvatarTemplateConfig = {
      merge: "extend",
      emotions: {
        happy: { asset: "happy.png", intent: "smiles", },
      },
      intentPatterns: [
        { pattern: "smile", emotion: "happy", },
        { pattern: "cry", emotion: "sad", },
      ],
    };

    const override: Partial<AvatarTemplateConfig> = {
      emotions: {
        happy: { asset: "override.png", intent: "grins", },
        sad: { asset: "sad.png", intent: "frowns", },
      },
      intentPatterns: [
        { pattern: "smile", emotion: "happy", },
        { pattern: "beam", emotion: "happy", },
      ],
    };

    const result = mergeAvatarConfig(base, override, "extend",);
    expect(result.emotions.happy?.asset,).toBe("happy.png",);
    expect(result.emotions.sad,).toBeDefined();
    // base (smile-happy, cry-sad) + beam-happy; smile-happy deduped → 3
    expect(result.intentPatterns,).toHaveLength(3,);
    expect(result.intentPatterns.map((p,) => p.pattern),).toContain("beam",);
  });
});

describe("mergeImageEditConfig", () => {
  test("extend adds new workflows", () => {
    const base: ImageEditTemplateConfig = {
      merge: "extend",
      workflows: {},
    };

    const override: Partial<ImageEditTemplateConfig> = {
      workflows: {
        upscale: {
          id: "upscale",
          name: "Upscale",
          category: "upscale",
          backend: "comfyui",
          description: "Upscale image",
        },
      },
    };

    const result = mergeImageEditConfig(base, override, "extend",);
    expect(result.workflows.upscale,).toBeDefined();
  });

  test("replace wipes all workflows", () => {
    const base: ImageEditTemplateConfig = {
      merge: "extend",
      workflows: {
        existing: {
          id: "existing",
          name: "Existing",
          category: "edit",
          backend: "comfyui",
          description: "Existing workflow",
        },
      },
    };

    const override: Partial<ImageEditTemplateConfig> = {
      workflows: {
        new: {
          id: "new",
          name: "New",
          category: "edit",
          backend: "comfyui",
          description: "New workflow",
        },
      },
    };

    const result = mergeImageEditConfig(base, override, "replace",);
    expect(result.workflows.existing,).toBeUndefined();
    expect(result.workflows.new,).toBeDefined();
  });
});

// ── Loader Integration Tests ────────────────────────────────

describe("loadTemplateConfig", () => {
  beforeEach(() => {
    setupTestDir();
  },);

  afterEach(() => {
    teardownTestDir();
  },);

  test("returns defaults when no template files exist", () => {
    const config = loadTemplateConfig(TEST_DIR,);
    // LLM system prompt defaults live in src/prompts/registry.ts; the config
    // layer starts empty (user overrides only).
    expect(config.llm.systemPrompts,).toEqual({},);
    expect(config.sd.profiles,).toEqual({},);
    expect(config.avatar.emotions,).toEqual({},);
    expect(config.imageEdit.workflows,).toEqual({},);
  });

  test("loads llm.yaml and merges with defaults", () => {
    writeTemplateFile(
      "llm.yaml",
      `merge: extend
systemPrompts:
  chat: "Custom chat prompt"
  summarize: "Custom summarize"
  imagePrompt: "Custom image prompt"
  ooc: "Custom ooc"
  custom: "New custom prompt"
`,
    );

    const config = loadTemplateConfig(TEST_DIR,);
    expect(config.llm.systemPrompts.chat,).toBe("Custom chat prompt",);
    expect(config.llm.systemPrompts.custom,).toBe("New custom prompt",);
  });

  test("loads avatar.yaml and merges emotions", () => {
    writeTemplateFile(
      "avatar.yaml",
      `merge: extend
emotions:
  custom:
    asset: custom.png
    intent: "Custom emotion"
intentPatterns:
  - pattern: custom
    emotion: custom
`,
    );

    const config = loadTemplateConfig(TEST_DIR,);
    expect(config.avatar.emotions.custom,).toBeDefined();
    expect(config.avatar.emotions.custom!.asset,).toBe("custom.png",);
    expect(config.avatar.intentPatterns,).toHaveLength(1,);
  });

  test("replace strategy wipes defaults", () => {
    writeTemplateFile(
      "avatar.yaml",
      `merge: replace
emotions:
  only:
    asset: only.png
    intent: "Only emotion"
`,
    );

    const config = loadTemplateConfig(TEST_DIR,);
    expect(config.avatar.emotions,).not.toHaveProperty("happy",);
    expect(config.avatar.emotions.only,).toBeDefined();
  });

  test("throws on invalid YAML", () => {
    writeTemplateFile("llm.yaml", "invalid: [yaml: broken",);

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      "Failed to load template config",
    );
  });

  test("rejects llm.yaml with a non-string systemPrompt value", () => {
    writeTemplateFile(
      "llm.yaml",
      `merge: extend
systemPrompts:
  gm: 42
`,
    );

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      "systemPrompts.gm must be a string",
    );
  });

  test("rejects llm.yaml with an illegal merge strategy", () => {
    writeTemplateFile("llm.yaml", "merge: banana",);

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      "merge must be one of replace|extend|override",
    );
  });

  test("rejects llm.yaml with a malformed chatFormat", () => {
    writeTemplateFile(
      "llm.yaml",
      `merge: extend
chatFormats:
  chatml:
    system: ok
    user: 42
    assistant: "a"
`,
    );

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      "chatFormats.chatml.user must be a string",
    );
  });

  test("loads image-edit.yaml workflows", () => {
    writeTemplateFile(
      "image-edit.yaml",
      `merge: extend
workflows:
  retouch:
    name: "Retouch"
    category: "photo"
    backend: "sd"
`,
    );

    const config = loadTemplateConfig(TEST_DIR,);
    expect(config.imageEdit.workflows.retouch?.name,).toBe("Retouch",);
  });

  test("loads character.yaml templates", () => {
    writeTemplateFile(
      "character.yaml",
      `merge: extend
templates:
  - name: "Custom"
    description: "A custom template"
`,
    );

    const config = loadTemplateConfig(TEST_DIR,);
    expect(config.character.templates.some((t,) => t.name === "Custom"),).toBe(true,);
  });

  test("loads character files from configs/characters", () => {
    const charsDir = path.join(TEST_DIR, "configs", "characters",);
    mkdirSync(charsDir, { recursive: true, },);
    writeFileSync(
      path.join(charsDir, "hero.yaml",),
      ["name: Hero", "description: A hero", "appearance: Cloaked", "",].join("\n",),
    );

    const config = loadTemplateConfig(TEST_DIR,);
    expect(config.character.templates.some((t,) => t.name === "Hero"),).toBe(true,);
  });

  test("rejects a non-array character templates block", () => {
    writeTemplateFile("character.yaml", "merge: extend\ntemplates: nope\n",);
    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      "templates must be an array of character template objects",
    );
  });

  test("rejects a character template with an unknown content rating", () => {
    writeTemplateFile(
      "character.yaml",
      `merge: extend
templates:
  - name: "Rated"
    description: "d"
    content_rating: "gore"
`,
    );

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      /content_rating must be one of/,
    );
  });

  // Regression: the validator used to hardcode a legacy sfw|questionable|
  // explicit set that disagreed with CharacterTemplateConfig.content_rating,
  // the characters section JSON Schema, and VALID_CONTENT_RATINGS. Every
  // legal non-sfw rating threw at load time while the two retired values
  // passed validation.
  test.each(["nsfw_mild", "nsfw_moderate", "nsfw_intense", "nsfw_extreme",],)(
    "accepts the canonical content rating %s",
    (rating,) => {
      writeTemplateFile(
        "character.yaml",
        `merge: extend
templates:
  - name: "Rated"
    description: "d"
    content_rating: "${rating}"
`,
      );

      expect(loadTemplateConfig(TEST_DIR,).character.templates[0]?.content_rating,).toBe(rating,);
    },
  );

  test.each(["questionable", "explicit",],)("rejects the retired content rating %s", (rating,) => {
    writeTemplateFile(
      "character.yaml",
      `merge: extend
templates:
  - name: "Rated"
    description: "d"
    content_rating: "${rating}"
`,
    );

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(/content_rating must be one of/,);
  },);

  test("rejects a character template entry that is not an object", () => {
    writeTemplateFile("character.yaml", "merge: extend\ntemplates:\n  - flat\n",);
    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(/templates\[0\] must be an object/,);
  });

  test("rejects a character template with a non-string description", () => {
    writeTemplateFile(
      "character.yaml",
      "merge: extend\ntemplates:\n  - name: X\n    description: 42\n",
    );

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      /templates\[0\]\.description must be a string/,
    );
  });

  test("rejects a character template with an empty name", () => {
    writeTemplateFile(
      "character.yaml",
      "merge: extend\ntemplates:\n  - name: ''\n    description: d\n",
    );

    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      /templates\[0\]\.name must be a non-empty string/,
    );
  });

  test("rejects a non-array image-edit workflows block", () => {
    writeTemplateFile("image-edit.yaml", "merge: extend\nworkflows: []\n",);
    expect(() => loadTemplateConfig(TEST_DIR,)).toThrow(
      /workflows must be an object mapping/,
    );
  });
});

// ── File Discovery Tests ────────────────────────────────────

describe("findTemplateFiles", () => {
  beforeEach(() => {
    setupTestDir();
  },);

  afterEach(() => {
    teardownTestDir();
  },);

  test("finds template files in configs/templates/", () => {
    writeTemplateFile("llm.yaml", "merge: extend",);
    writeTemplateFile("sd.yaml", "merge: extend",);

    const files = findTemplateFiles(TEST_DIR,);
    expect(files.has("llm",),).toBe(true,);
    expect(files.has("sd",),).toBe(true,);
  });

  test("first match wins for duplicate domains", () => {
    writeTemplateFile("llm.yaml", "merge: extend",);

    const files = findTemplateFiles(TEST_DIR,);
    expect(files.size,).toBe(1,);
  });
});

// ── Canonical merge semantics ───────────────────────────────
//
// replace: base discarded | override: override wins per key |
// extend: base wins on conflict, new keys added

describe("canonical merge semantics", () => {
  test("llm extend keeps base prompt on conflict, adds new", () => {
    const base: LlmTemplateConfig = {
      merge: "extend",
      systemPrompts: { chat: "base", gm: "base-gm", },
      chatFormats: {},
    };

    const override: Partial<LlmTemplateConfig> = {
      systemPrompts: { chat: "override", custom: "new", },
    };

    const result = mergeLlmConfig(base, override, "extend",);
    expect(result.systemPrompts.chat,).toBe("base",);
    expect(result.systemPrompts.custom,).toBe("new",);
    expect(result.systemPrompts.gm,).toBe("base-gm",);
    expect(result.merge,).toBe("extend",);
  });

  test("llm replace discards base entirely", () => {
    const base: LlmTemplateConfig = {
      merge: "extend",
      systemPrompts: { chat: "base", gm: "base-gm", },
      chatFormats: {},
    };

    const override: Partial<LlmTemplateConfig> = {
      systemPrompts: { chat: "only", },
    };

    const result = mergeLlmConfig(base, override, "replace",);
    expect(result.systemPrompts,).toEqual({ chat: "only", },);
    expect(result.systemPrompts.gm,).toBeUndefined();
  });

  test("sd extend keeps base profile on conflict", () => {
    const base: SdTemplateConfig = {
      merge: "extend",
      profiles: {
        shared: {
          id: "shared",
          name: "Base",
          families: ["x",],
          promptFormat: "tags",
          maxTokenHint: 75,
          defaults: { cfgScale: 7, steps: 25, sampler: "euler", },
        },
      },
      modelMatching: [],
    };

    const override: Partial<SdTemplateConfig> = {
      profiles: {
        shared: {
          id: "shared",
          name: "Override",
          families: ["x",],
          promptFormat: "tags",
          maxTokenHint: 75,
          defaults: { cfgScale: 7, steps: 25, sampler: "euler", },
        },
      },
    };

    const result = mergeSdConfig(base, override, "extend",);
    expect(result.profiles.shared!.name,).toBe("Base",);
  });

  test("image-edit extend keeps base workflow on conflict", () => {
    const base: ImageEditTemplateConfig = {
      merge: "extend",
      workflows: { w: { id: "w", name: "base", category: "cat", backend: "comfy", description: "d", }, },
    };

    const override: Partial<ImageEditTemplateConfig> = {
      workflows: { w: { id: "w", name: "override", category: "cat", backend: "comfy", description: "d", }, },
    };

    const result = mergeImageEditConfig(base, override, "extend",);
    expect(result.workflows.w!.name,).toBe("base",);
  });

  test("character extend keeps base template on name conflict", () => {
    const base: CharacterTemplateConfig = {
      merge: "extend",
      templates: [{ name: "Shared", description: "d", system_prompt: "base", },],
    };

    const override: Partial<CharacterTemplateConfig> = {
      templates: [
        { name: "Shared", description: "d", system_prompt: "override", },
        { name: "New", description: "d", system_prompt: "new", },
      ],
    };

    const result = mergeCharacterConfig(base, override, "extend",);
    const shared = result.templates.find((t,) => t.name === "Shared");
    expect(shared?.system_prompt,).toBe("base",);
    expect(result.templates.some((t,) => t.name === "New"),).toBe(true,);
  });

  test("image-edit override lets the override win on conflict", () => {
    const base: ImageEditTemplateConfig = {
      merge: "extend",
      workflows: { w: { id: "w", name: "base", category: "cat", backend: "comfy", description: "d", }, },
    };

    const override: Partial<ImageEditTemplateConfig> = {
      workflows: {
        w: { id: "w", name: "override", category: "cat", backend: "comfy", description: "d", },
        n: { id: "n", name: "new", category: "cat", backend: "comfy", description: "d", },
      },
    };

    const result = mergeImageEditConfig(base, override, "override",);
    expect(result.workflows.w!.name,).toBe("override",);
    expect(result.workflows.n,).toBeDefined();
  });

  test("image-edit replace discards base workflows", () => {
    const base: ImageEditTemplateConfig = {
      merge: "extend",
      workflows: { w: { id: "w", name: "base", category: "cat", backend: "comfy", description: "d", }, },
    };

    expect(mergeImageEditConfig(base, {}, "replace",).workflows,).toEqual({},);
  });

  test("character override replaces the template of the same name", () => {
    const base: CharacterTemplateConfig = {
      merge: "extend",
      templates: [{ name: "Shared", description: "d", system_prompt: "base", },],
    };

    const override: Partial<CharacterTemplateConfig> = {
      templates: [{ name: "Shared", description: "d", system_prompt: "override", },],
    };

    const result = mergeCharacterConfig(base, override, "override",);
    expect(result.templates.find((t,) => t.name === "Shared")?.system_prompt,).toBe("override",);
  });

  test("character replace discards base templates", () => {
    const base: CharacterTemplateConfig = {
      merge: "extend",
      templates: [{ name: "Shared", description: "d", system_prompt: "base", },],
    };

    expect(mergeCharacterConfig(base, {}, "replace",).templates,).toEqual([],);
  });
});
