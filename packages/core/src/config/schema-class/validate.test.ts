// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Validation rules for the translation providers and the response-header
// policies. Sibling of schema-class.test.ts (which owns the generic rules);
// this file owns the branches the translation-feature work added.
//
// Resource contract: pure functions over a cloned default config — no DB,
// no files, no ports.
import { describe, expect, test, } from "bun:test";
import { createConfigSchema, } from "./index";
import { validate, } from "./validate";
import { validateComfyUIModels, } from "./validate-comfyui";

/**
 * A mutable clone of the default config.
 */
function defaults() {
  return structuredClone(createConfigSchema().defaults,);
}

describe("validate — translation providers", () => {
  test("accepts a fully-configured DeepL provider", () => {
    const cfg = defaults();
    cfg.generation.providers.deepl = {
      name: "deepl",
      label: "DeepL",
      authKey: "key-1",
      freeTier: true,
      model: "en-us",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  test("throws for a DeepL provider without an authKey", () => {
    const cfg = defaults();
    cfg.generation.providers.deepl = {
      name: "deepl",
      label: "DeepL",
      authKey: "",
      freeTier: true,
      model: "en-us",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("deepl requires authKey",);
  });

  test("throws for a DeepL provider without a default target language", () => {
    const cfg = defaults();
    cfg.generation.providers.deepl = {
      name: "deepl",
      label: "DeepL",
      authKey: "key-1",
      freeTier: true,
      model: "",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("deepl requires model",);
  });

  test("accepts a fully-configured LibreTranslate provider", () => {
    const cfg = defaults();
    cfg.generation.providers.libretranslate = {
      name: "lt",
      label: "LibreTranslate",
      baseUrl: "https://libretranslate.com",
      model: "en",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  test("throws for a LibreTranslate provider without a baseUrl", () => {
    const cfg = defaults();
    cfg.generation.providers.libretranslate = {
      name: "lt",
      label: "LibreTranslate",
      baseUrl: "",
      model: "en",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("libretranslate requires baseUrl",);
  });

  test("throws for a LibreTranslate provider without a default target language", () => {
    const cfg = defaults();
    cfg.generation.providers.libretranslate = {
      name: "lt",
      label: "LibreTranslate",
      baseUrl: "https://libretranslate.com",
      model: "",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("libretranslate requires model",);
  });

  test("accepts a fully-configured Google Translate provider", () => {
    const cfg = defaults();
    cfg.generation.providers.googleTranslate = {
      name: "gt",
      label: "Google Translate",
      apiKey: "g-key",
      model: "en",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  test("throws for a Google Translate provider without an apiKey", () => {
    const cfg = defaults();
    cfg.generation.providers.googleTranslate = {
      name: "gt",
      label: "Google Translate",
      apiKey: "",
      model: "en",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("googleTranslate requires apiKey",);
  });

  test("throws for a Google Translate provider without a default target language", () => {
    const cfg = defaults();
    cfg.generation.providers.googleTranslate = {
      name: "gt",
      label: "Google Translate",
      apiKey: "g-key",
      model: "",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("googleTranslate requires model",);
  });
});

describe("validate — response-header policies", () => {
  test("throws for an unknown x-frame-options value", () => {
    const cfg = defaults();
    (cfg.headers as unknown as Record<string, unknown>).xFrameOptions = "ALLOW-FROM";
    expect(() => {
      validate(cfg,);
    },).toThrow("xFrameOptions",);
  });

  test("throws for an unknown cross-origin-opener-policy value", () => {
    const cfg = defaults();
    (cfg.headers as unknown as Record<string, unknown>).crossOriginOpenerPolicy = "unsafe-none";
    expect(() => {
      validate(cfg,);
    },).toThrow("crossOriginOpenerPolicy",);
  });

  test("throws for an unknown cross-origin-embedder-policy value", () => {
    const cfg = defaults();
    (cfg.headers as unknown as Record<string, unknown>).crossOriginEmbedderPolicy = "require-corp-unknown";
    expect(() => {
      validate(cfg,);
    },).toThrow("crossOriginEmbedderPolicy",);
  });

  test("throws for an unknown cross-origin-resource-policy value", () => {
    const cfg = defaults();
    (cfg.headers as unknown as Record<string, unknown>).crossOriginResourcePolicy = "same-site";
    expect(() => {
      validate(cfg,);
    },).toThrow("crossOriginResourcePolicy",);
  });

  test("accepts the null (unset) header policies", () => {
    const cfg = defaults();
    (cfg.headers as unknown as Record<string, unknown>).xFrameOptions = null;
    (cfg.headers as unknown as Record<string, unknown>).crossOriginOpenerPolicy = null;
    (cfg.headers as unknown as Record<string, unknown>).crossOriginEmbedderPolicy = null;
    (cfg.headers as unknown as Record<string, unknown>).crossOriginResourcePolicy = null;
    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });
});

describe("validate — ollamaNative target language", () => {
  test("throws for an ollamaNative provider without a model", () => {
    const cfg = defaults();
    cfg.generation.providers.ollamaNative = {
      name: "oll",
      label: "Ollama",
      model: "",
      baseUrl: "http://localhost:11434",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
      models: {},
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("ollamaNative requires model",);
  });
});

describe("validate — ComfyUI video model pins", () => {
  /** @param models */
  function videoConfig(models: Record<string, unknown>,) {
    const cfg = defaults();
    cfg.generation.providers.video = [{
      name: "h3-local",
      baseUrl: "http://127.0.0.1:8188",
      apiFamily: "comfyui",
      workflow: "minimax-h3",
      timeout: 30_000,
      generationTimeout: 600_000,
      models,
    },] as never;

    return cfg;
  }

  test("accepts role-compatible pins", () => {
    expect(() =>
      validate(videoConfig({
        clip: "umt5.safetensors",
        diffusion: "h3.gguf",
        vae: "vae.bin",
      },),)
    ).not.toThrow();
  });

  test("rejects an incompatible extension", () => {
    expect(() => validateComfyUIModels(videoConfig({ clip: "notes.json", },),)).toThrow(
      /Invalid ComfyUI clip model/,
    );
  });

  test("rejects noVae together with a VAE pin", () => {
    expect(() => validate(videoConfig({ noVae: true, vae: "vae.bin", },),)).toThrow(
      /sets models.noVae and models.vae/,
    );
  });
});

describe("validate — provider tokensPerDay cap", () => {
  function capConfig(tokensPerDay: number,) {
    const cfg = defaults();
    cfg.generation.providers.openaiCompatible = [{
      name: "cap-p",
      label: "Cap",
      baseUrl: "https://api.example.com/v1",
      model: "m1",
      timeout: 1000,
      retries: 0,
      allowUserApiKey: true,
      models: {},
      tokensPerDay,
    },];

    return cfg;
  }

  test("accepts a positive cap and rejects zero/negative", () => {
    expect(() => validate(capConfig(1000,),)).not.toThrow();
    expect(() => validate(capConfig(0,),)).toThrow(/tokensPerDay/,);
    expect(() => validate(capConfig(-5,),)).toThrow(/tokensPerDay/,);
  });

  test("accepts subscription authMode + credential env name; rejects unknown authMode and malformed env name", () => {
    const cfg = capConfig(1000,);
    const p = cfg.generation.providers.openaiCompatible[0]!;
    p.authMode = "subscription";
    p.subscriptionCredentialEnv = "MY_SUB_TOKEN";
    expect(() => validate(cfg,)).not.toThrow();
    p.authMode = "bogus-mode" as typeof p.authMode;
    expect(() => validate(cfg,)).toThrow(/authMode/,);
    p.authMode = "subscription";
    p.subscriptionCredentialEnv = "not a name";
    expect(() => validate(cfg,)).toThrow(/subscriptionCredentialEnv/,);
  });

  test("accepts non-negative per-model pricingPer1M; rejects negative components", () => {
    const cfg = capConfig(1000,);
    const p = cfg.generation.providers.openaiCompatible[0]!;
    p.models = {
      m1: { contextLimit: 128000, maxOutput: 4096, pricingPer1M: { input: 3, output: 15, cacheRead: 0.3, }, },
    };

    expect(() => validate(cfg,)).not.toThrow();
    p.models.m1!.pricingPer1M = { input: -1, };
    expect(() => validate(cfg,)).toThrow(/pricingPer1M/,);
  });
});

describe("validate — rag caps", () => {
  test("accepts the default rag section", () => {
    expect(() => {
      validate(defaults(),);
    },).not.toThrow();
  });

  test("throws for a non-positive rag.topK", () => {
    const cfg = defaults();
    cfg.rag.topK = 0;
    expect(() => {
      validate(cfg,);
    },).toThrow("rag.topK",);
  });

  test("throws for rag.minScore above 1", () => {
    const cfg = defaults();
    cfg.rag.minScore = 2;
    expect(() => {
      validate(cfg,);
    },).toThrow("rag.minScore",);
  });
});
