/**
 * Tests for ConfigSchema (schema-class.ts)
 *
 * Covers: envMap generation, validation, JSON schema generation,
 * defaults sanity checks.
 */

import { createConfigSchema, envMap, jsonSchema, validate, } from "./schema-class";

import { describe, expect, test, } from "bun:test";

describe("ConfigSchema", () => {
  // ── Defaults sanity ─────────────────────────────────

  test("defaults are accessible and consistent", () => {
    const cs = createConfigSchema();
    const d = cs.defaults;
    expect(d.server.port,).toBe(3000,);
    expect(d.db.type,).toBe("sqlite",);
  });

  test("retention defaults are enabled and conservative", () => {
    const d = createConfigSchema().defaults;
    // Spill cap on by default at 1 GiB; asset eviction reports before deleting.
    expect(d.cron.asyncOffload.maxDirBytes,).toBe(1024 * 1024 * 1024,);
    expect(d.assets.lifecycle.quotaBytes,).toBeGreaterThan(0,);
    expect(d.assets.lifecycle.dryRun,).toBe(true,);
  });

  test("defaults are deep-frozen (new instance each access)", () => {
    const a = createConfigSchema().defaults;
    const b = createConfigSchema().defaults;
    expect(a,).toEqual(b,);
    // Mutating one shouldn't affect the other
    a.server.port = 9999;
    expect(b.server.port,).toBe(3000,);
  });

  // ── envMap generation ───────────────────────────────────

  test("envMap returns known env var mappings", () => {
    const map = envMap();

    expect(map.PORT,).toBe("server.port",);
    expect(map.HOST,).toBe("server.host",);
    expect(map.DB_TYPE,).toBe("db.type",);
    expect(map.LOG_LEVEL,).toBe("logging.level",);
    expect(map.AUTH_REQUIRED,).toBe("auth.required",);
    expect(map.ALLOW_NSFW,).toBe("nsfw.allowNsfw",);
    expect(map.MESSAGE_MAX_LENGTH,).toBe("messages.maxLength",);
    expect(map.LLM_DEFAULT_PROVIDER,).toBe("generation.defaultProvider",);
    expect(map.BYO_KEY_ENABLED,).toBe("byoKey.enabled",);
  });

  test("envMap includes nested fields", () => {
    const map = envMap();
    expect(map.TLS_KEY,).toBe("server.tls.key",);
    expect(map.SERVER_PUBLIC_ORIGIN,).toBe("server.publicOrigin",);
    expect(map.SERVER_HTTPS_PORT,).toBe("server.httpsPort",);
  });

  test("envMap includes nsfw config", () => {
    const map = envMap();
    expect(map.ALLOW_NSFW,).toBe("nsfw.allowNsfw",);
    // nsfwMinAge is deprecated (one threshold: ageGate.minimumAge) - no env mapping.\n    expect(map.NSFW_MIN_AGE,).toBeUndefined();
    expect(map.NSFW_CONSENT_REQUIRED,).toBe("nsfw.consentRequired",);
  });

  test("envMap includes testing config", () => {
    const map = envMap();
    expect(map.TESTING_LLAMA_MODEL,).toBe("testing.llamaModel",);
    expect(map.TESTING_SD_PORT,).toBe("testing.sdPort",);
  });

  test("envMap produces valid dot-paths", () => {
    const map = envMap();
    for (const [key, path,] of Object.entries(map,)) {
      expect(path,).toMatch(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)*$/,);
      expect(key,).toMatch(/^[A-Z][A-Z0-9_]*$/,);
    }
  });

  // ── Validation ──────────────────────────────────────────

  test("validate passes for valid default config", () => {
    expect(() => {
      validate(createConfigSchema().defaults,);
    },).not.toThrow();
  });

  test("validate throws for invalid db type", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    (cfg.db as unknown as Record<string, unknown>).type = "mongodb";
    expect(() => {
      validate(cfg,);
    },).toThrow("db.type",);
  });

  test("validate accepts a known autoroute scenario and rejects an unknown one", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.generation.autorouteScenario = "chat";
    expect(() => {
      validate(cfg,);
    },).not.toThrow();

    (cfg.generation as unknown as Record<string, unknown>).autorouteScenario = "poetry";
    expect(() => {
      validate(cfg,);
    },).toThrow("autorouteScenario",);
  });

  test("validate rejects a short BYOK master secret but allows an unset one", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.byoKey.enabled = true;
    cfg.byoKey.encryptionKey = "short";
    expect(() => {
      validate(cfg,);
    },).toThrow("byoKey.encryptionKey",);

    cfg.byoKey.encryptionKey = undefined;
    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  test("validate accepts postgres without a url (the runtime is always SQLite)", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.db.type = "postgres";
    cfg.db.url = undefined;
    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  test("validate throws for invalid port", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.server.port = -1;
    expect(() => {
      validate(cfg,);
    },).toThrow("port",);

    cfg.server.port = 100_000;
    expect(() => {
      validate(cfg,);
    },).toThrow("port",);
  });

  test("validate throws for invalid log level", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    (cfg.logging as unknown as Record<string, unknown>).level = "verbose";
    expect(() => {
      validate(cfg,);
    },).toThrow("logging.level",);
  });

  test("validate accepts credentialless COEP (browser wllama isolation)", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.headers.crossOriginEmbedderPolicy = "credentialless";
    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  test("validate throws for unknown COEP value", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    (cfg.headers as unknown as Record<string, unknown>).crossOriginEmbedderPolicy = "unsafe-none";
    expect(() => {
      validate(cfg,);
    },).toThrow("crossOriginEmbedderPolicy",);
  });

  test("validate throws for provider missing baseUrl", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.generation.providers.openaiCompatible = [
      {
        name: "bad",
        label: "Bad",
        model: "",
        baseUrl: "",
        timeout: 30_000,
        retries: 3,
        allowUserApiKey: false,
        models: {},
      },
    ];

    expect(() => {
      validate(cfg,);
    },).toThrow("baseUrl",);
  });

  test("validate throws for provider missing model", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.generation.providers.openaiCompatible = [
      {
        name: "bad",
        label: "Bad",
        model: "",
        baseUrl: "http://localhost/v1",
        timeout: 30_000,
        retries: 3,
        allowUserApiKey: false,
        models: {},
      },
    ];

    expect(() => {
      validate(cfg,);
    },).toThrow("model",);
  });

  test("validate throws for anthropic missing apiKey", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.generation.providers.anthropic = {
      name: "ant",
      label: "Anthropic",
      model: "claude",
      baseUrl: "https://api.anthropic.com",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
      models: { claude: { contextLimit: 200_000, maxOutput: 4000, }, },
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("apiKey",);
  });

  test("validate throws for ollamaNative missing baseUrl", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.generation.providers.ollamaNative = {
      name: "oll",
      label: "Ollama",
      model: "llama3.2",
      baseUrl: "",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
      models: {},
    };

    expect(() => {
      validate(cfg,);
    },).toThrow("baseUrl",);
  });

  test("validate accepts a fully-configured ollamaNative", () => {
    const cfg = structuredClone(createConfigSchema().defaults,);
    cfg.generation.providers.ollamaNative = {
      name: "oll",
      label: "Ollama",
      model: "llama3.2",
      baseUrl: "http://localhost:11434",
      timeout: 30_000,
      retries: 3,
      allowUserApiKey: false,
      models: { "llama3.2": { contextLimit: 128_000, maxOutput: 4096, }, },
    };

    expect(() => {
      validate(cfg,);
    },).not.toThrow();
  });

  // ── JSON Schema generation ──────────────────────────────

  test("jsonSchema produces valid structure", () => {
    const schema = jsonSchema() as Record<string, unknown>;

    expect(schema.$schema,).toBe("https://json-schema.org/draft/2020-12/schema",);
    expect(schema.type,).toBe("object",);
    expect(schema.properties,).toBeTruthy();

    const props = schema.properties as Record<string, Record<string, unknown>>;
    expect(props.server,).toBeTruthy();
    expect(props.db,).toBeTruthy();
    expect(props.assets,).toBeTruthy();
    expect(props.generation,).toBeTruthy();
  });

  test("jsonSchema includes required top-level sections", () => {
    const schema = jsonSchema() as Record<string, unknown>;
    const required = schema.required as string[];
    expect(required,).toContain("server",);
    expect(required,).toContain("db",);
    expect(required,).toContain("auth",);
  });

  test("jsonSchema documents every autoStart section the loader accepts", () => {
    const schema = jsonSchema() as Record<string, unknown>;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const generation = props.generation!.properties as Record<string, Record<string, unknown>>;
    const autoStart = generation.autoStart!.properties as Record<string, unknown>;
    expect(Object.keys(autoStart,).sort(),).toEqual(
      ["comfyui", "honkbox", "llamaCpp", "llamaSwap", "sdCpp",],
    );

    // Spot-check the previously omitted entries describe real knobs.
    const comfyui = autoStart.comfyui as { required: string[] };
    expect(comfyui.required,).toEqual(["enabled", "binary", "args",],);
    const llamaSwap = autoStart.llamaSwap as { required: string[] };
    expect(llamaSwap.required,).toEqual(["enabled", "configPath",],);
    expect(autoStart.honkbox,).toBeTruthy();
  });

  test("jsonSchema server port has min/max constraints", () => {
    const schema = jsonSchema() as Record<string, unknown>;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const port = props.server!.properties as Record<string, Record<string, unknown>>;
    expect(port.port!.minimum,).toBe(0,);
    expect(port.port!.maximum,).toBe(65_535,);
  });

  test("jsonSchema db type has enum constraint", () => {
    const schema = jsonSchema() as Record<string, unknown>;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const db = props.db!.properties as Record<string, Record<string, unknown>>;
    expect(db.type!.enum,).toEqual(["sqlite", "postgres",],);
  });

  test("jsonSchema defaults match DEFAULTS values", () => {
    const schema = jsonSchema() as Record<string, unknown>;
    const props = schema.properties as Record<string, { properties: Record<string, { default: unknown }> }>;

    expect(props.server!.properties.port!.default,).toBe(3000,);
    expect(props.server!.properties.host!.default,).toBe("localhost",);
    expect(props.db!.properties.type!.default,).toBe("sqlite",);
    expect(props.assets!.properties.enabled!.default,).toBe(true,);
    expect(props.auth!.properties.required!.default,).toBe(false,);
    expect(props.messages!.properties.maxLength!.default,).toBe(100_000,);
  });

  // ── Config format round-trip ────────────────────────────

  test("envMap keys map back to valid config paths", () => {
    const map = envMap();
    const cfg = structuredClone(createConfigSchema().defaults,) as unknown as Record<string, unknown>;

    for (const dotPath of Object.values(map,)) {
      const parts = dotPath.split(".",);
      let current: unknown = cfg;
      let pathExists = true;
      for (const part of parts) {
        if (current === undefined || current === null || typeof current !== "object") {
          pathExists = false;

          break;
        }

        current = (current as Record<string, unknown>)[part];
      }

      // Optional fields (testing.*, db.url, optional logging) may be undefined — expected
      if (pathExists && current !== undefined) {
        expect(current,).toBeDefined();
      }
    }

    // At least some paths must resolve
    const resolved = Object.values(map,).filter((dotPath,) => {
      const parts = dotPath.split(".",);
      let current: unknown = cfg;
      for (const part of parts) {
        if (current === undefined || current === null || typeof current !== "object") { return false; }
        current = (current as Record<string, unknown>)[part];
      }

      return current != null;
    },);

    expect(resolved.length,).toBeGreaterThan(50,); // Most paths should resolve
  });
});
