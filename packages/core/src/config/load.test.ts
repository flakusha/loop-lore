import { beforeAll, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createLogger, getLogger, type Logger, setGlobalLogger, } from "../logger";
import {
  coerceValue,
  deepMerge,
  isLoopbackHost,
  loadConfig,
  SESSION_JWT_DIVERGENCE_TOLERANCE_SEC,
  sessionJwtDivergenceWarning,
  setByPath,
  validateAuthSafety,
  validateConfig,
  validateDatabaseSafety,
} from "./load";
import { resetDatabaseSafetyWarningsForTests, } from "./load/db-warnings";
import { normalizeConfig, } from "./load/parse";
import { isDevRunMode, } from "./run-mode";
import type { Config, } from "./schema";
import { createConfigSchema, } from "./schema-class";

beforeAll(() => {
  // loadConfig → template expansion calls getLogger(), which throws unless a
  // root logger exists. Other tests initialize it as a module side effect;
  // --isolate processes skip that, so init here explicitly.
  createLogger({ level: "error", },);
},);

describe("DEFAULTS", () => {
  /** */
  function defaults() {
    return structuredClone(createConfigSchema().defaults,);
  }

  test("has all required config sections", () => {
    const cfg = defaults();
    expect(cfg.server,).toBeDefined();
    expect(cfg.db,).toBeDefined();
    expect(cfg.assets,).toBeDefined();
    expect(cfg.assistant,).toBeDefined();
    expect(cfg.logging,).toBeDefined();
    expect(cfg.tui,).toBeDefined();
    expect(cfg.docs,).toBeDefined();
  });

  test("server defaults to port 3000", () => {
    expect(defaults().server.port,).toBe(3000,);
  });

  test("db defaults to sqlite", () => {
    expect(defaults().db.type,).toBe("sqlite",);
  });

  test("defaults are deeply frozen-compatible (no shared references)", () => {
    const clone1 = defaults();
    const clone2 = defaults();
    clone1.server.port = 9999;
    expect(clone2.server.port,).toBe(3000,);
  });
});

describe("deepMerge", () => {
  test("merges nested objects recursively", () => {
    const base = { a: 1, nested: { x: 10, y: 20, }, };
    const override: Partial<typeof base> = { nested: { x: 10, y: 99, }, };
    const result = deepMerge(base, override,);
    expect(result,).toEqual({ a: 1, nested: { x: 10, y: 99, }, },);
  });

  test("scalar values override without merging", () => {
    const base = { name: "original", count: 5, };
    const override: Partial<typeof base> = { count: 10, };
    const result = deepMerge(base, override,);
    expect(result,).toEqual({ name: "original", count: 10, },);
  });

  test("undefined values in override are ignored", () => {
    const base = { a: 1, b: 2, };
    const override: Partial<typeof base> = { b: undefined, };
    const result = deepMerge(base, override,);
    expect(result,).toEqual({ a: 1, b: 2, },);
  });

  test("arrays are replaced, not merged", () => {
    const base = { items: [1, 2, 3,], };
    const override: Partial<typeof base> = { items: [4, 5,], };
    const result = deepMerge(base, override,);
    expect(result.items,).toEqual([4, 5,],);
  });

  test("null override replaces existing value", () => {
    const base: Record<string, unknown> = { value: "hello", };
    const override: Partial<typeof base> = { value: null, };
    const result = deepMerge(base, override,);
    expect(result.value,).toBeNull();
  });

  test("new keys from override are added", () => {
    const base: Record<string, unknown> = { a: 1, };
    const override: Partial<typeof base> = { b: 2, };
    const result = deepMerge(base, override,);
    expect(result,).toEqual({ a: 1, b: 2, },);
  });

  test("deep merge preserves untouched nested keys", () => {
    const base = { server: { port: 3000, host: "0.0.0.0", }, };
    const result = deepMerge(base, { server: { port: 8080, host: "0.0.0.0", }, },);
    expect(result,).toEqual({ server: { port: 8080, host: "0.0.0.0", }, },);
  });
});

describe("coerceValue", () => {
  test("parses number from string", () => {
    expect(coerceValue("8080", "number",),).toBe(8080,);
  });

  test("parses 'true' to boolean true", () => {
    expect(coerceValue("true", "boolean",),).toBe(true,);
  });

  test("parses '1' to boolean true", () => {
    expect(coerceValue("1", "boolean",),).toBe(true,);
  });

  test("parses 'false' to boolean false", () => {
    expect(coerceValue("false", "boolean",),).toBe(false,);
  });

  test("parses '0' to boolean false", () => {
    expect(coerceValue("0", "boolean",),).toBe(false,);
  });

  test("returns string as-is for string type", () => {
    expect(coerceValue("hello", "string",),).toBe("hello",);
  });

  test("rejects a non-boolean string for a boolean target", () => {
    expect(() => coerceValue("maybe", "boolean",)).toThrow(/Cannot coerce/,);
  });
});

describe("setByPath", () => {
  test("sets value at nested path", () => {
    const object: Record<string, unknown> = {};
    setByPath(object, "server.port", 8080,);
    expect(object,).toEqual({ server: { port: 8080, }, },);
  });

  test("creates intermediate objects for path", () => {
    const object: Record<string, unknown> = {};
    setByPath(object, "a.b.c", "deep",);
    expect(object,).toEqual({ a: { b: { c: "deep", }, }, },);
  });

  test("overwrites existing scalar at path part with object", () => {
    const object: Record<string, unknown> = { existing: true, };
    setByPath(object, "existing.nested", "value",);
    expect(object,).toEqual({ existing: { nested: "value", }, },);
  });

  test("single-part path sets top-level key", () => {
    const object: Record<string, unknown> = {};
    setByPath(object, "key", "value",);
    expect(object,).toEqual({ key: "value", },);
  });
});

describe("validateConfig", () => {
  /** */
  function validConfig(): Config {
    return structuredClone(createConfigSchema().defaults,);
  }

  test("passes on valid defaults", () => {
    expect(() => {
      validateConfig(validConfig(),);
    },).not.toThrow();
  });

  test("throws on invalid db.type", () => {
    const config = validConfig();
    (config.db as unknown as Record<string, unknown>).type = "mysql";
    expect(() => {
      validateConfig(config,);
    },).toThrow(/db\.type/,);
  });

  test("accepts postgres without url (the runtime is always SQLite)", () => {
    const config = validConfig();
    config.db.type = "postgres";
    (config.db as unknown as Record<string, unknown>).url = undefined;
    expect(() => {
      validateConfig(config,);
    },).not.toThrow();
  });

  test("passes on postgres with url", () => {
    const config = validConfig();
    config.db.type = "postgres";
    config.db.url = "postgres://localhost:5432/test";
    expect(() => {
      validateConfig(config,);
    },).not.toThrow();
  });

  test("rejects port out of range", () => {
    const config = validConfig();
    config.server.port = -1;
    expect(() => {
      validateConfig(config,);
    },).toThrow(/port/,);

    config.server.port = 100_000;
    expect(() => {
      validateConfig(config,);
    },).toThrow(/port/,);
  });

  test("rejects a non-finite port that bypasses range comparisons", () => {
    const config = validConfig();
    config.server.port = Number.NaN;
    expect(() => {
      validateConfig(config,);
    },).toThrow(/port/,);
  });

  test("throws on port 65536", () => {
    const config = validConfig();
    config.server.port = 65_536;
    expect(() => {
      validateConfig(config,);
    },).toThrow(/port/,);
  });

  test("throws on invalid logging level", () => {
    const config = validConfig();
    config.logging.level = "verbose" as "debug";
    expect(() => {
      validateConfig(config,);
    },).toThrow(/logging\.level/,);
  });
});

describe("Config layer merging", () => {
  test("deepMerge applies multiple layers in order", () => {
    const schema = { server: { port: 3000, host: "0.0.0.0", }, };
    const defaultConfig = { server: { port: 8080, }, };
    const localConfig = { server: { host: "127.0.0.1", }, };

    let result = deepMerge(schema as Record<string, unknown>, defaultConfig,) as typeof schema;
    result = deepMerge(result as Record<string, unknown>, localConfig,) as typeof schema;

    expect(result.server.port,).toBe(8080,); // from config.default
    expect(result.server.host,).toBe("127.0.0.1",); // from config.local
  });

  test("local override wins over default for same key", () => {
    const base = { server: { port: 3000, }, };
    const defaultConfig = { server: { port: 8080, }, };
    const localConfig = { server: { port: 9999, }, };

    let result = deepMerge(base, defaultConfig,);
    result = deepMerge(result, localConfig,);

    expect(result.server.port,).toBe(9999,);
  });

  test("undefined in local does not erase default value", () => {
    const base = { server: { port: 3000, }, };
    const defaultConfig = { server: { port: 8080, }, };
    const localConfig = { server: { port: undefined as unknown as number, }, };

    let result = deepMerge(base, defaultConfig,);
    result = deepMerge(result, localConfig,);

    expect(result.server.port,).toBe(8080,);
  });

  test("env.yaml layer overrides local config", () => {
    const base = { server: { port: 3000, }, };
    const defaultConfig = { server: { port: 8080, }, };
    const localConfig = { server: { port: 9999, }, };
    const envYaml = { server: { port: 4000, }, };

    let result = deepMerge(base, defaultConfig,);
    result = deepMerge(result, localConfig,);
    result = deepMerge(result, envYaml,);

    expect(result.server.port,).toBe(4000,);
  });

  test("env vars override all config layers", () => {
    const base = { server: { port: 3000, }, };
    const defaultConfig = { server: { port: 8080, }, };
    const localConfig = { server: { port: 9999, }, };
    const envYaml = { server: { port: 4000, }, };

    let result = deepMerge(base, defaultConfig,);
    result = deepMerge(result, localConfig,);
    result = deepMerge(result, envYaml,);

    // Simulate env var override
    (result.server as Record<string, unknown>).port = 5000;

    expect(result.server.port,).toBe(5000,);
  });
});

// Bun's mock.module is process-global and cannot be unmocked: without
// --isolate, an earlier file (e.g. config/hot-reload.test.ts) may have
// replaced ./load with a `{ loadConfig: () => ({}) }` stub. The stub keeps
// the export name, so only a behavior probe detects it: roundtrip a minimal
// config through a scratch dir and skip when loadConfig is non-functional
// (pristine-module guard; see generation/providers/registry.test.ts).
function isLoadConfigFunctional(): boolean {
  // loadConfig requires an initialized logger (normally set up in
  // beforeAll); init a throwaway one so the probe tests the module, not
  // the logger lifecycle.
  createLogger({ level: "error", },);
  const dir = mkdtempSync(join(tmpdir(), "load-probe-",),);
  try {
    writeFileSync(join(dir, "config.toml",), "[server]\nport = 4141\n",);
    const cfg = loadConfig(dir,) as { server?: { port?: number } } | undefined;
    return cfg?.server?.port === 4141;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
}

const describeLoadReal = isLoadConfigFunctional() ? describe : describe.skip;

describeLoadReal("loadConfig integration", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "load-config-test-",),);

  /**
   * @param files
   */
  function setupConfigFiles(files: Record<string, string>,) {
    rmSync(tmpDir, { recursive: true, force: true, },);
    // Create all parent directories needed by file paths
    const dirs = new Set<string>();
    for (const name of Object.keys(files,)) {
      const dir = join(tmpDir, ...name.split("/",).slice(0, -1,),);
      if (dir !== tmpDir) { dirs.add(dir,); }
    }

    mkdirSync(tmpDir, { recursive: true, },);
    for (const dir of dirs) {
      mkdirSync(dir, { recursive: true, },);
    }

    for (const [name, content,] of Object.entries(files,)) {
      writeFileSync(join(tmpDir, name,), content,);
    }
  }

  /** */
  function cleanup() {
    rmSync(tmpDir, { recursive: true, force: true, },);
  }

  test("loads config.toml from project root", () => {
    setupConfigFiles({
      "config.toml": `
[server]
port = 7171

[generation.autoStart.llamaSwap]
enabled = true
configPath = "/tmp/llama-swap.yaml"
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.server.port,).toBe(7171,);
      expect(config.generation.autoStart?.llamaSwap?.enabled,).toBe(true,);
      expect(config.generation.autoStart?.llamaSwap?.configPath,).toBe("/tmp/llama-swap.yaml",);
    } finally {
      cleanup();
    }
  });

  test("LOOP_LORE_CONFIG loads the named per-instance file and its domain configs", () => {
    setupConfigFiles({
      "config.yaml": 'server:\n  port: 7001\nfederation:\n  peers:\n    - origin: "http://127.0.0.1:7002"\n',
      "inst-b/config.yaml":
        'server:\n  port: 7002\nfederation:\n  peers:\n    - origin: "http://127.0.0.1:7001"\n  seeds:\n    - "http://127.0.0.1:7001"\n',
      "inst-b/configs/config.server.yaml": 'server:\n  host: "127.0.0.1"\n',
    },);

    const prev = process.env.LOOP_LORE_CONFIG;
    try {
      const shared = loadConfig(tmpDir, { skipFirstBootPromotion: true, },);
      expect(shared.server.port,).toBe(7001,);
      expect(shared.federation.peers.map((peer,) => peer.origin),).toEqual(["http://127.0.0.1:7002",],);
      process.env.LOOP_LORE_CONFIG = join(tmpDir, "inst-b", "config.yaml",);
      const instanceB = loadConfig(tmpDir, { skipFirstBootPromotion: true, },);
      expect(instanceB.server.port,).toBe(7002,);
      expect(instanceB.server.host,).toBe("127.0.0.1",);
      expect(instanceB.federation.peers.map((peer,) => peer.origin),).toEqual(["http://127.0.0.1:7001",],);
      expect(instanceB.federation.seeds,).toEqual(["http://127.0.0.1:7001",],);
    } finally {
      if (prev === undefined) { delete process.env.LOOP_LORE_CONFIG; }
      else { process.env.LOOP_LORE_CONFIG = prev; }

      cleanup();
    }
  });

  test("LOOP_LORE_CONFIG pointing at a missing file fails loud", () => {
    setupConfigFiles({ "config.yaml": "server:\n  port: 7001\n", },);
    const prev = process.env.LOOP_LORE_CONFIG;
    try {
      process.env.LOOP_LORE_CONFIG = join(tmpDir, "missing.yaml",);
      expect(() => loadConfig(tmpDir, { skipFirstBootPromotion: true, },)).toThrow(
        /Explicit config file does not exist/,
      );
    } finally {
      if (prev === undefined) { delete process.env.LOOP_LORE_CONFIG; }
      else { process.env.LOOP_LORE_CONFIG = prev; }

      cleanup();
    }
  });

  test("parses generation.autoStart.comfyui with all knobs", () => {
    setupConfigFiles({
      "config.toml": `
[generation.autoStart.comfyui]
enabled = true
binary = "python"
args = ["main.py", "--listen", "--port", "8188"]
baseUrl = "http://127.0.0.1:8188"
readinessTimeoutMs = 60000
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.generation.autoStart?.comfyui?.enabled,).toBe(true,);
      expect(config.generation.autoStart?.comfyui?.binary,).toBe("python",);
      expect(config.generation.autoStart?.comfyui?.args,).toEqual(["main.py", "--listen", "--port", "8188",],);
      expect(config.generation.autoStart?.comfyui?.baseUrl,).toBe("http://127.0.0.1:8188",);
      expect(config.generation.autoStart?.comfyui?.readinessTimeoutMs,).toBe(60000,);
    } finally {
      cleanup();
    }
  });

  test("parses generation.autoStart.honkbox with all knobs", () => {
    setupConfigFiles({
      "config.toml": `
[generation.autoStart.honkbox]
enabled = true
port = 9010
host = "127.0.0.1"
apiKey = "secret-token"
configPath = "/tmp/honkbox.yaml"
dataDir = "/tmp/honkbox-data"
envFile = "/tmp/honkbox.env"
llmBackend = "llama-server"
extraArgs = ["--verbose"]
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.generation.autoStart?.honkbox?.enabled,).toBe(true,);
      expect(config.generation.autoStart?.honkbox?.port,).toBe(9010,);
      expect(config.generation.autoStart?.honkbox?.host,).toBe("127.0.0.1",);
      expect(config.generation.autoStart?.honkbox?.apiKey,).toBe("secret-token",);
      expect(config.generation.autoStart?.honkbox?.configPath,).toBe("/tmp/honkbox.yaml",);
      expect(config.generation.autoStart?.honkbox?.dataDir,).toBe("/tmp/honkbox-data",);
      expect(config.generation.autoStart?.honkbox?.envFile,).toBe("/tmp/honkbox.env",);
      expect(config.generation.autoStart?.honkbox?.llmBackend,).toBe("llama-server",);
      expect(config.generation.autoStart?.honkbox?.extraArgs,).toEqual(["--verbose",],);
    } finally {
      cleanup();
    }
  });

  test("comfyui auto-start defaults: absent baseUrl falls back, absent key stays off", () => {
    setupConfigFiles({
      "config.toml": `
[generation.autoStart.comfyui]
enabled = true
binary = "python"
args = ["main.py"]
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.generation.autoStart?.comfyui?.baseUrl,).toBeUndefined();
      expect(config.generation.autoStart?.comfyui?.readinessTimeoutMs,).toBeUndefined();
    } finally {
      cleanup();
    }

    setupConfigFiles({ "config.toml": "", },);
    try {
      expect(loadConfig(tmpDir,).generation.autoStart,).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("rejects a bad comfyui auto-start value at load", () => {
    setupConfigFiles({
      "config.toml": `
[generation.autoStart.comfyui]
enabled = true
binary = "python"
args = "not-an-array"
`,
    },);

    try {
      expect(() => loadConfig(tmpDir,)).toThrow(/autoStart|comfyui|args/,);
    } finally {
      cleanup();
    }
  });

  test("assistant.gmToolKeywordGate loads false and defaults to true when unset", () => {
    setupConfigFiles({
      "config.toml": `
[assistant]
gmToolKeywordGate = false
`,
    },);

    try {
      expect(loadConfig(tmpDir,).assistant.gmToolKeywordGate,).toBe(false,);
    } finally {
      cleanup();
    }

    setupConfigFiles({
      "config.toml": `
[server]
port = 7171
`,
    },);

    try {
      expect(loadConfig(tmpDir,).assistant.gmToolKeywordGate,).toBe(true,);
    } finally {
      cleanup();
    }
  });

  test("rejects a bedrock provider config at load (no implementation exists)", () => {
    setupConfigFiles({
      "config.toml": `
[server]
port = 7171

[generation.providers.bedrock]
name = "bedrock-main"
label = "Bedrock"
region = "us-east-1"
model = "anthropic.claude-3-5-sonnet"
timeout = 30000
retries = 3
allowUserApiKey = false

[generation.providers.bedrock.models]
"anthropic.claude-3-5-sonnet" = { contextWindow = 200000 }
`,
    },);

    try {
      expect(() => loadConfig(tmpDir,)).toThrow(/bedrock/i,);
    } finally {
      cleanup();
    }
  });

  test("loads config.yaml from configs/ subdirectory", () => {
    setupConfigFiles({
      "configs/config.yaml": `
server:
  port: 8282
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.server.port,).toBe(8282,);
    } finally {
      cleanup();
    }
  });

  test("config.local.toml overrides config.toml", () => {
    setupConfigFiles({
      "config.toml": `
[server]
port = 7171
`,
      "config.local.toml": `
[server]
port = 9999
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.server.port,).toBe(9999,);
    } finally {
      cleanup();
    }
  });

  test("config.default.toml is merged under config.toml", () => {
    setupConfigFiles({
      "config.default.toml": `
[server]
port = 5555
`,
      "config.toml": `
[server]
port = 7171
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.server.port,).toBe(7171,);
    } finally {
      cleanup();
    }
  });

  test("missing config file uses schema defaults", () => {
    setupConfigFiles({},);
    try {
      const config = loadConfig(tmpDir,);
      expect(config.server.port,).toBe(3000,);
      expect(config.generation.autoStart,).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("autoStart from config.toml survives deep merge", () => {
    setupConfigFiles({
      "config.toml": `
[generation.autoStart.llamaSwap]
enabled = true
configPath = "~/models/llama-swap.yaml"
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.generation.autoStart,).toBeDefined();
      expect(config.generation.autoStart?.llamaSwap?.enabled,).toBe(true,);
      expect(config.generation.autoStart?.llamaSwap?.configPath,).toBe("~/models/llama-swap.yaml",);
    } finally {
      cleanup();
    }
  });

  test("env.yaml flat ENV_MAP keys hoist to nested config paths", () => {
    setupConfigFiles({
      "env.yaml": `
TELEMETRY_PII_SECRET: telemetry-flat-secret-from-env-file
server:
  port: 8484
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.observability.telemetry.piiSecret,).toBe("telemetry-flat-secret-from-env-file",);
      expect(config.server.port,).toBe(8484,);
    } finally {
      cleanup();
    }
  });

  test("env.yaml explicit nested key wins over flat ENV_MAP key", () => {
    setupConfigFiles({
      "env.yaml": `
TELEMETRY_PII_SECRET: flat-value
observability:
  telemetry:
    piiSecret: nested-value
`,
    },);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.observability.telemetry.piiSecret,).toBe("nested-value",);
    } finally {
      cleanup();
    }
  });

  test("normalizeConfig strips empty-string and null scalars", () => {
    const input: Record<string, unknown> = {
      server: { host: "", port: null, tls: false, },
      db: { type: "sqlite", filename: "", },
      _unused: null,
    };

    const result = normalizeConfig(input,) as Record<string, unknown>;
    expect(result.server as Record<string, unknown>,).not.toHaveProperty("host",);
    expect(result.server as Record<string, unknown>,).not.toHaveProperty("port",);
    expect((result.server as Record<string, unknown>).tls,).toBe(false,);
    expect((result.db as Record<string, unknown>).type,).toBe("sqlite",);
    expect(result.db as Record<string, unknown>,).not.toHaveProperty("filename",);
    expect(result,).not.toHaveProperty("_unused",);
  });

  test("loadConfig normalizeConfig applies to env.yaml only, not main config files", () => {
    // An empty host is a wildcard bind, which solo-mode safety now refuses;
    // this test is about normalization scope, so opt out of that guard.
    const original = process.env.UNSAFE_SOLO_REMOTE_BIND;
    process.env.UNSAFE_SOLO_REMOTE_BIND = "true";
    try {
      // Empty host in main config file is NOT normalized (config normalization
      // applies only to env.yaml / env-var layer, not to user config files).
      setupConfigFiles({
        "config.yaml": `
server:
  host: ""
db:
  type: sqlite
`,
      },);

      const config = loadConfig(tmpDir,);
      // host stays empty (normalization is env-layer only)
      expect(config.server.host,).toBe("",);
    } finally {
      if (original === undefined) { delete process.env.UNSAFE_SOLO_REMOTE_BIND; }
      else { process.env.UNSAFE_SOLO_REMOTE_BIND = original; }

      cleanup();
    }
  });

  // ── template expansion validation (TASK-validate-expansion-config-at-load-time) ──

  test("rejects an expansion config whose intentPatterns reference an unknown emotion", () => {
    try {
      setupConfigFiles({
        "configs/templates/expansion.yaml": [
          "merge: extend",
          "emotions:",
          "  happy:",
          "    asset: happy.png",
          '    intent: "The character smiles warmly"',
          "intentPatterns:",
          '  - pattern: "determined"',
          "    emotion: determined",
          "",
        ].join("\n",),
      },);

      // A typo must be rejected at load, naming the file and the offending key.
      expect(() => loadConfig(tmpDir,)).toThrow(/EXPANSION CONFIG/,);
      expect(() => loadConfig(tmpDir,)).toThrow(/expansion\.yaml/,);
      expect(() => loadConfig(tmpDir,)).toThrow(/unknown emotion: determined/,);
    } finally {
      cleanup();
    }
  });

  test("a valid expansion config still loads", () => {
    try {
      setupConfigFiles({
        "configs/templates/expansion.yaml": [
          "merge: extend",
          "emotions:",
          "  proud:",
          "    asset: proud.png",
          '    intent: "The character stands tall"',
          "intentPatterns:",
          '  - pattern: "swagger"',
          "    emotion: proud",
          "",
        ].join("\n",),
      },);

      const config = loadConfig(tmpDir,);
      expect(config.templates.avatar.emotions.proud,).toEqual({
        asset: "proud.png",
        intent: "The character stands tall",
      },);

      expect(config.templates.avatar.intentPatterns,).toContainEqual({ pattern: "swagger", emotion: "proud", },);
    } finally {
      cleanup();
    }
  });

  test("boots on SQLite with db.type=postgres and says so loudly", () => {
    setupConfigFiles({
      "config.toml": `
[db]
type = "postgres"
url = "postgresql://localhost/loop-lore"
`,
    },);

    resetDatabaseSafetyWarningsForTests();
    const loaded: { config?: ReturnType<typeof loadConfig> } = {};
    const warnings = captureWarnings(() => {
      loaded.config = loadConfig(tmpDir,);
    },);

    expect(loaded.config?.db.type,).toBe("postgres",);
    const warning = warnings.find((line,) => line.includes("db.type=postgres",));
    expect(warning,).toBeDefined();
    expect(warning ?? "",).toContain("is not implemented in this build - running SQLite",);
    expect(warning ?? "",).not.toContain("Postgres",);
  });

  test("boots on SQLite with db.type=postgres and NO url, and says so loudly", () => {
    setupConfigFiles({
      "config.toml": `
[db]
type = "postgres"
`,
    },);

    resetDatabaseSafetyWarningsForTests();
    const loaded: { config?: ReturnType<typeof loadConfig> } = {};
    const warnings = captureWarnings(() => {
      loaded.config = loadConfig(tmpDir,);
    },);

    expect(loaded.config?.db.type,).toBe("postgres",);
    const warning = warnings.find((line,) => line.includes("db.type=postgres",));
    expect(warning,).toBeDefined();
    expect(warning ?? "",).toContain("is not implemented in this build - running SQLite",);
    expect(warning ?? "",).toContain("db.url is ignored",);
  });

  test("primary reporter secret env wins over the legacy HMAC alias", () => {
    const primary = process.env["NSFW_FLAG_REPORTER_HASH_SECRET"];
    const legacy = process.env["NSFW_MODERATION_HMAC_SECRET"];
    process.env["NSFW_FLAG_REPORTER_HASH_SECRET"] = "primary-secret";
    process.env["NSFW_MODERATION_HMAC_SECRET"] = "legacy-secret";
    setupConfigFiles({},);

    try {
      const config = loadConfig(tmpDir,);
      expect(config.nsfw.reporterHashSecret,).toBe("primary-secret",);
    } finally {
      if (primary === undefined) { delete process.env["NSFW_FLAG_REPORTER_HASH_SECRET"]; }
      else { process.env["NSFW_FLAG_REPORTER_HASH_SECRET"] = primary; }

      if (legacy === undefined) { delete process.env["NSFW_MODERATION_HMAC_SECRET"]; }
      else { process.env["NSFW_MODERATION_HMAC_SECRET"] = legacy; }

      cleanup();
    }
  });

  test("empty env + empty dir boots: seeds instance env secrets instead of throwing", () => {
    const saved = new Map<string, string | undefined>();
    for (
      const key of [
        "NODE_ENV",
        "NSFW_PII_SECRET",
        "NSFW_FLAG_REPORTER_HASH_SECRET",
        "NSFW_MODERATION_HMAC_SECRET",
        "TELEMETRY_PII_SECRET",
      ]
    ) {
      saved.set(key, process.env[key],);
      delete process.env[key];
    }

    const previousStateDir = process.env["LOOP_LORE_STATE_DIR"];
    process.env["LOOP_LORE_STATE_DIR"] = join(tmpDir, "state",);
    setupConfigFiles({},);
    try {
      const config = loadConfig(tmpDir,);
      expect(config.nsfw.piiSecret!.length,).toBeGreaterThanOrEqual(32,);
      const envText = readFileSync(join(tmpDir, "state", "port-3000", "env",), "utf8",);
      for (
        const key of [
          "NSFW_PII_SECRET",
          "NSFW_FLAG_REPORTER_HASH_SECRET",
          "TELEMETRY_PII_SECRET",
          "BYO_KEY_ENCRYPTION_KEY",
          "SERVER_ENCRYPTION_KEY",
        ]
      ) {
        expect(envText.includes(`${key}=`,),).toBe(true,);
      }
    } finally {
      if (previousStateDir === undefined) { delete process.env["LOOP_LORE_STATE_DIR"]; }
      else { process.env["LOOP_LORE_STATE_DIR"] = previousStateDir; }

      for (const [key, value,] of saved) {
        if (value === undefined) { delete process.env[key]; }
        else { process.env[key] = value; }
      }

      cleanup();
    }
  });

  test("seeds the env file and slug marker under the effective PORT slug", () => {
    const saved = withEnv({
      AUTH_ADMIN_PASSWORD: undefined,
      AUTH_ADMIN_USERNAME: undefined,
      AUTH_CSRF_SECRET: undefined,
      AUTH_JWT_SECRET: undefined,
      AUTH_REQUIRED: "true",
      HOST: undefined,
      LOOP_LORE_INSTANCE: undefined,
      LOOP_LORE_STATE_DIR: join(tmpDir, "state",),
      PORT: "8080",
    },);

    setupConfigFiles({},);
    try {
      // These integration tests exercise the seeding side effect itself, so
      // they opt back into it despite the test-runner default skip.
      const config = loadConfig(tmpDir, { skipInstanceEnv: false, },);
      expect(config.server.port,).toBe(8080,);
      expect(existsSync(join(tmpDir, "state", "port-8080", "env",),),).toBe(true,);
      expect(existsSync(join(tmpDir, "state", "port-3000", "env",),),).toBe(false,);
      expect(readFileSync(join(tmpDir, "state", ".last-slug",), "utf8",).trim(),).toBe("port-8080",);
    } finally {
      restoreEnv(saved,);
      cleanup();
    }
  });

  test("writes exactly one slug marker", () => {
    const saved = withEnv({
      HOST: undefined,
      LOOP_LORE_INSTANCE: undefined,
      LOOP_LORE_STATE_DIR: join(tmpDir, "state",),
      PORT: undefined,
    },);

    setupConfigFiles({},);
    try {
      loadConfig(tmpDir, { skipInstanceEnv: false, },);
      const slugs = readdirSync(join(tmpDir, "state",),).filter((name,) => name.includes("slug",)).sort();
      expect(slugs,).toEqual([".last-slug",],);
    } finally {
      restoreEnv(saved,);
      cleanup();
    }
  });

  test("keeps a configured encryption key out of the seeded env file", () => {
    const smk = "ab".repeat(32,);
    const saved = withEnv({
      AUTH_ADMIN_PASSWORD: undefined,
      AUTH_ADMIN_USERNAME: undefined,
      AUTH_CSRF_SECRET: undefined,
      AUTH_JWT_SECRET: undefined,
      AUTH_REQUIRED: "true",
      ENCRYPTION_ENABLED: undefined,
      ENCRYPTION_REQUIRED: undefined,
      HOST: undefined,
      LOOP_LORE_INSTANCE: undefined,
      LOOP_LORE_STATE_DIR: join(tmpDir, "state",),
      PORT: undefined,
      SERVER_ENCRYPTION_KEY: undefined,
    },);

    setupConfigFiles({
      "config.yaml": `encryption:\n  required: true\n  serverEncryptionKey: "${smk}"\n`,
    },);

    try {
      const config = loadConfig(tmpDir, { skipInstanceEnv: false, },);
      expect(config.encryption.serverEncryptionKey,).toBe(smk,);
      const envFile = readFileSync(join(tmpDir, "state", "port-3000", "env",), "utf8",);
      expect(envFile,).toContain("AUTH_JWT_SECRET=",);
      expect(envFile,).not.toContain("SERVER_ENCRYPTION_KEY",);
    } finally {
      restoreEnv(saved,);
      cleanup();
    }
  });

  test("loads a config.federation.toml domain file into config.federation", () => {
    setupConfigFiles({
      "configs/config.federation.toml": `
[federation]
enabled = true
seeds = ["http://127.0.0.1:7001"]

[[federation.peers]]
origin = "http://127.0.0.1:7002"
`,
    },);

    try {
      const config = loadConfig(tmpDir, { skipFirstBootPromotion: true, },);
      expect(config.federation.enabled,).toBe(true,);
      expect(config.federation.seeds,).toEqual(["http://127.0.0.1:7001",],);
      expect(config.federation.peers.map((peer,) => peer.origin),).toEqual(["http://127.0.0.1:7002",],);
    } finally {
      cleanup();
    }
  });

  test("leaves config.federation at its defaults with no federation domain file", () => {
    setupConfigFiles({ "config.toml": "", },);
    try {
      const config = loadConfig(tmpDir, { skipFirstBootPromotion: true, },);
      expect(config.federation.enabled,).toBe(false,);
      expect(config.federation.peers,).toEqual([],);
      expect(config.federation.seeds,).toEqual([],);
    } finally {
      cleanup();
    }
  });

  test("MESH_PSK env var overrides the federation domain file", () => {
    const saved = withEnv({ MESH_PSK: "env-psk", },);
    setupConfigFiles({
      "configs/config.federation.toml": `
[federation]
enabled = true
meshPsk = "file-psk"
`,
    },);

    try {
      const config = loadConfig(tmpDir, { skipFirstBootPromotion: true, },);
      expect(config.federation.meshPsk,).toBe("env-psk",);
    } finally {
      restoreEnv(saved,);
      cleanup();
    }
  });

  test("rejects an invalid PORT before writing state", () => {
    const saved = withEnv({
      HOST: undefined,
      LOOP_LORE_INSTANCE: undefined,
      LOOP_LORE_STATE_DIR: join(tmpDir, "state",),
      PORT: "abc",
    },);

    setupConfigFiles({},);
    try {
      expect(() => loadConfig(tmpDir,)).toThrow(/PORT must be a non-negative finite number/,);
      expect(existsSync(join(tmpDir, "state",),),).toBe(false,);
    } finally {
      restoreEnv(saved,);
      cleanup();
    }
  });
},);

/**
 * Apply env entries (`undefined` deletes) and return the previous values.
 * @param entries - keys to set or delete for the duration of a test
 * @returns previous values, for {@link restoreEnv}
 */
function withEnv(entries: Record<string, string | undefined>,): Map<string, string | undefined> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value,] of Object.entries(entries,)) {
    saved.set(key, process.env[key],);
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }

  return saved;
}

/**
 * @param saved - values returned by {@link withEnv}
 */
function restoreEnv(saved: Map<string, string | undefined>,): void {
  for (const [key, value,] of saved) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }
}

/**
 * @param run - the code whose log warnings are captured
 * @returns the warning messages the logger received
 */
function captureWarnings(run: () => void,): string[] {
  const warnings: string[] = [];
  const stub: Logger = {
    trace() {},
    debug() {},
    info() {},
    warn(message,) {
      warnings.push(String(typeof message === "string" ? message : JSON.stringify(message,),),);
    },
    error() {},
    fatal() {},
    child() {
      return stub;
    },
    addTransport() {},
    setBindings() {},
    setLevel() {},
    async flush() {},
  };

  const previous = getLogger();
  setGlobalLogger(stub,);
  try {
    run();
  } finally {
    setGlobalLogger(previous,);
  }

  return warnings;
}

describe("validateDatabaseSafety", () => {
  /**
   * @param overrides
   */
  function sqliteConfig(overrides?: Partial<Config["db"]>,): Config {
    const defaults = structuredClone(createConfigSchema().defaults,);
    defaults.db.type = "sqlite";
    defaults.db.sqliteFilename = "/tmp/test.db";
    if (overrides) { Object.assign(defaults.db, overrides,); }
    return defaults;
  }

  test("allows sqlite with instance_count=1", () => {
    const original = process.env.INSTANCE_COUNT;
    try {
      process.env.INSTANCE_COUNT = "1";
      expect(() => {
        validateDatabaseSafety(sqliteConfig(),);
      },).not.toThrow();
    } finally {
      if (original === undefined) { delete process.env.INSTANCE_COUNT; }
      else { process.env.INSTANCE_COUNT = original; }
    }
  });

  test("rejects sqlite with instance_count > 1", () => {
    const original = process.env.INSTANCE_COUNT;
    try {
      process.env.INSTANCE_COUNT = "3";
      expect(() => {
        validateDatabaseSafety(sqliteConfig(),);
      },).toThrow(/not safe with 3 instances/,);
    } finally {
      if (original === undefined) { delete process.env.INSTANCE_COUNT; }
      else { process.env.INSTANCE_COUNT = original; }
    }
  });

  test("rejects sqlite when UNSAFE_SQLITE_MULTIINSTANCE is set", () => {
    const original = process.env.UNSAFE_SQLITE_MULTIINSTANCE;
    try {
      process.env.UNSAFE_SQLITE_MULTIINSTANCE = "true";
      expect(() => {
        validateDatabaseSafety(sqliteConfig(),);
      },).toThrow(/UNSAFE_SQLITE_MULTIINSTANCE=true is set/,);
    } finally {
      if (original === undefined) { delete process.env.UNSAFE_SQLITE_MULTIINSTANCE; }
      else { process.env.UNSAFE_SQLITE_MULTIINSTANCE = original; }
    }
  });

  test("allows postgres with any instance count", () => {
    const original = process.env.INSTANCE_COUNT;
    try {
      process.env.INSTANCE_COUNT = "10";
      const config = sqliteConfig({ type: "postgres", url: "postgresql://localhost/db", },);
      expect(() => {
        validateDatabaseSafety(config,);
      },).not.toThrow();
    } finally {
      if (original === undefined) { delete process.env.INSTANCE_COUNT; }
      else { process.env.INSTANCE_COUNT = original; }
    }
  });

  test("allows sqlite when INSTANCE_COUNT is unset (defaults to 1)", () => {
    const original = process.env.INSTANCE_COUNT;
    try {
      delete process.env.INSTANCE_COUNT;
      expect(() => {
        validateDatabaseSafety(sqliteConfig(),);
      },).not.toThrow();
    } finally {
      if (original === undefined) { delete process.env.INSTANCE_COUNT; }
      else { process.env.INSTANCE_COUNT = original; }
    }
  });

  test("keeps booting on SQLite when db.type=postgres is configured", () => {
    const original = process.env.INSTANCE_COUNT;
    try {
      delete process.env.INSTANCE_COUNT;
      const config = sqliteConfig({ type: "postgres", url: "postgresql://localhost/db", },);
      expect(() => {
        validateDatabaseSafety(config,);
      },).not.toThrow();
    } finally {
      if (original === undefined) { delete process.env.INSTANCE_COUNT; }
      else { process.env.INSTANCE_COUNT = original; }
    }
  });

  test("warns that db.type=postgres is not implemented, without asking for a Postgres", () => {
    resetDatabaseSafetyWarningsForTests();
    const config = sqliteConfig({ type: "postgres", url: "postgresql://localhost/db", },);
    const warnings = captureWarnings(() => {
      validateDatabaseSafety(config,);
    },);

    const warning = warnings.find((line,) => line.includes("db.type=postgres",));
    expect(warning,).toBeDefined();
    expect(warning ?? "",).toContain("is not implemented in this build - running SQLite",);
    expect(warning ?? "",).not.toContain("Postgres",);
  });

  test("the multi-instance message no longer recommends Postgres", () => {
    const original = process.env.INSTANCE_COUNT;
    try {
      process.env.INSTANCE_COUNT = "3";
      let message = "";
      try {
        validateDatabaseSafety(sqliteConfig(),);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error,);
      }

      expect(message,).toContain("not safe with 3 instances",);
      expect(message,).toContain("one instance per database file",);
      expect(message,).not.toContain("Postgres",);
    } finally {
      if (original === undefined) { delete process.env.INSTANCE_COUNT; }
      else { process.env.INSTANCE_COUNT = original; }
    }
  });

  test("the shared-path guard is active without INSTANCE_COUNT or LOOP_LORE_INSTANCE", () => {
    resetDatabaseSafetyWarningsForTests();
    const saved = new Map<string, string | undefined>([
      ["INSTANCE_COUNT", process.env.INSTANCE_COUNT,],
      ["LOOP_LORE_INSTANCE", process.env.LOOP_LORE_INSTANCE,],
      ["LOOP_LORE_DB_PATH", process.env.LOOP_LORE_DB_PATH,],
    ],);

    try {
      delete process.env.INSTANCE_COUNT;
      delete process.env.LOOP_LORE_INSTANCE;
      process.env.LOOP_LORE_DB_PATH = "/tmp/shared-loop-lore.db";
      const warnings = captureWarnings(() => {
        validateDatabaseSafety(sqliteConfig(),);
      },);

      expect(warnings.some((line,) => line.includes("LOOP_LORE_DB_PATH",)),).toBe(true,);
    } finally {
      for (const [key, value,] of saved) {
        if (value === undefined) { delete process.env[key]; }
        else { process.env[key] = value; }
      }
    }
  });
});

describe("validateAuthSafety", () => {
  /**
   * @param overrides
   */
  function authConfig(overrides?: Partial<Config["auth"]>,): Config {
    const defaults = structuredClone(createConfigSchema().defaults,);
    Object.assign(defaults.auth, overrides,);
    return defaults;
  }

  test("skips check when auth.required is false (solo mode)", () => {
    // Empty secret is fine in solo mode — solo users never see JWTs.
    expect(() => {
      validateAuthSafety(authConfig({ required: false, jwtSecret: "", },),);
    },).not.toThrow();
  });

  test("refuses non-loopback bind in solo mode (BUG-harden-auth-refuse-or-loudly-gate-non-loopback-bind-while-au)", () => {
    const config = authConfig({ required: false, },);
    Object.assign(config.server, { host: "0.0.0.0", },);

    expect(() => {
      validateAuthSafety(config,);
    },).toThrow(/AUTH SAFETY.*not a loopback/,);
  });

  test('refuses an empty solo bind host (Bun binds every interface for hostname "")', () => {
    const config = authConfig({ required: false, },);
    Object.assign(config.server, { host: "", },);

    expect(() => {
      validateAuthSafety(config,);
    },).toThrow(/AUTH SAFETY.*not a loopback/,);
  });

  test("allows non-loopback solo bind with UNSAFE_SOLO_REMOTE_BIND=true", () => {
    const config = authConfig({ required: false, },);
    Object.assign(config.server, { host: "0.0.0.0", },);
    const original = process.env.UNSAFE_SOLO_REMOTE_BIND;
    try {
      process.env.UNSAFE_SOLO_REMOTE_BIND = "true";
      expect(() => {
        validateAuthSafety(config,);
      },).not.toThrow();
    } finally {
      if (original === undefined) { delete process.env.UNSAFE_SOLO_REMOTE_BIND; }
      else { process.env.UNSAFE_SOLO_REMOTE_BIND = original; }
    }
  });

  test("allows non-loopback bind when auth.required is true", () => {
    const config = authConfig({ required: true, jwtSecret: "a".repeat(48,), },);
    Object.assign(config.server, { host: "0.0.0.0", },);

    expect(() => {
      validateAuthSafety(config,);
    },).not.toThrow();
  });

  test("isLoopbackHost classifies loopback vs network hosts", () => {
    expect(isLoopbackHost("localhost",),).toBe(true,);
    expect(isLoopbackHost("127.0.0.1",),).toBe(true,);
    expect(isLoopbackHost("127.8.8.8",),).toBe(true,);
    expect(isLoopbackHost("::1",),).toBe(true,);
    expect(isLoopbackHost("[::1]",),).toBe(true,);
    expect(isLoopbackHost("api.localhost",),).toBe(true,);

    expect(isLoopbackHost("0.0.0.0",),).toBe(false,);
    expect(isLoopbackHost("::",),).toBe(false,);
    expect(isLoopbackHost("192.168.1.5",),).toBe(false,);
    expect(isLoopbackHost("example.com",),).toBe(false,);
  });

  test("rejects empty secret when auth.required is true", () => {
    expect(() => {
      validateAuthSafety(authConfig({ required: true, jwtSecret: "", },),);
    },).toThrow(/AUTH SAFETY.*jwtSecret is empty/,);
  });

  test("rejects short secret when auth.required is true", () => {
    expect(() => {
      validateAuthSafety(authConfig({ required: true, jwtSecret: "tooshort", },),);
    },).toThrow(/AUTH SAFETY.*characters.*minimum: 32/,);
  });

  test("rejects secret of exactly 31 characters", () => {
    const secret = "a".repeat(31,);
    expect(() => {
      validateAuthSafety(authConfig({ required: true, jwtSecret: secret, },),);
    },).toThrow(/AUTH SAFETY/,);
  });

  test("accepts secret of exactly 32 characters", () => {
    const secret = "a".repeat(32,);
    expect(() => {
      validateAuthSafety(authConfig({ required: true, jwtSecret: secret, },),);
    },).not.toThrow();
  });

  test("accepts a realistic random base64 secret", () => {
    // 48 bytes of base64 = 64 characters — well above minimum.
    const secret = "k6QmH8sPv2xN4jR1tYbD9wLcEgF3hKaZ7uMoA0iBnW5rTqX8yJlP2vSdF6hZ4mN1";
    expect(secret.length,).toBeGreaterThanOrEqual(32,);
    expect(() => {
      validateAuthSafety(authConfig({ required: true, jwtSecret: secret, },),);
    },).not.toThrow();
  });

  test("placeholder secret 'change-me-now' is rejected as too short", () => {
    expect(() => {
      validateAuthSafety(authConfig({ required: true, jwtSecret: "change-me-now", },),);
    },).toThrow(/AUTH SAFETY/,);
  });
});

describe("solo auth run-mode policy", () => {
  /**
   * @param overrides
   */
  function authConfig(overrides?: Partial<Config["auth"]>,): Config {
    const defaults = structuredClone(createConfigSchema().defaults,);
    Object.assign(defaults.auth, overrides,);
    return defaults;
  }

  /** Set env vars; returns a restore fn. The preload leaves dev mode on. */
  function withEnv(vars: Record<string, string | undefined>,): () => void {
    const saved = new Map<string, string | undefined>();
    for (const [key, value,] of Object.entries(vars,)) {
      saved.set(key, process.env[key],);
      if (value === undefined) { delete process.env[key]; }
      else { process.env[key] = value; }
    }

    return () => {
      for (const [key, value,] of saved) {
        if (value === undefined) { delete process.env[key]; }
        else { process.env[key] = value; }
      }
    };
  }

  test("rejects solo outside dev run mode", () => {
    const restore = withEnv({ LOOP_LORE_RUN_MODE: undefined, AUTH_REQUIRED: undefined, },);
    try {
      expect(() => validateAuthSafety(authConfig({ required: false, },),)).toThrow(/AUTH POLICY/,);
    } finally {
      restore();
    }
  });

  test("rejects solo in dev when AUTH_REQUIRED is explicitly false", () => {
    const restore = withEnv({ LOOP_LORE_RUN_MODE: "dev", AUTH_REQUIRED: "false", },);
    try {
      expect(() => validateAuthSafety(authConfig({ required: false, },),)).toThrow(/AUTH POLICY/,);
    } finally {
      restore();
    }
  });

  test("allows solo in dev with the auth environment unset", () => {
    const restore = withEnv({ LOOP_LORE_RUN_MODE: "dev", AUTH_REQUIRED: undefined, },);
    try {
      expect(() => validateAuthSafety(authConfig({ required: false, },),)).not.toThrow();
    } finally {
      restore();
    }
  });

  test("rejects solo when AUTH_REQUIRED came from env-file provenance", () => {
    const restore = withEnv({ LOOP_LORE_RUN_MODE: "dev", AUTH_REQUIRED: undefined, },);
    try {
      expect(() => validateAuthSafety(authConfig({ required: false, },), { authModeEnvExplicit: true, },))
        .toThrow(/AUTH POLICY/,);
    } finally {
      restore();
    }
  });

  test("allows required auth outside dev run mode", () => {
    const restore = withEnv({ LOOP_LORE_RUN_MODE: undefined, AUTH_REQUIRED: undefined, },);
    try {
      expect(() => validateAuthSafety(authConfig({ required: true, jwtSecret: "a".repeat(48,), },),)).not.toThrow();
    } finally {
      restore();
    }
  });

  test("isDevRunMode matches only the exact dev value", () => {
    expect(isDevRunMode({ LOOP_LORE_RUN_MODE: "dev", },),).toBe(true,);
    expect(isDevRunMode({ LOOP_LORE_RUN_MODE: "development", },),).toBe(false,);
    expect(isDevRunMode({},),).toBe(false,);
  });
});

describe("sessionJwtDivergenceWarning (BUG-fix-auth-warn-when-sessiontimeouthours-and-jwtexpiresin-dive)", () => {
  /**
   * @param overrides
   */
  function authConfig(overrides?: Partial<Config["auth"]>,): Config {
    const defaults = structuredClone(createConfigSchema().defaults,);
    Object.assign(defaults.auth, overrides,);
    return defaults;
  }

  test("returns null when the knobs agree (defaults: 24h vs 86400s)", () => {
    expect(sessionJwtDivergenceWarning({ sessionTimeoutHours: 24, jwtExpiresIn: 86_400, },),).toBeNull();
  });

  test("returns null within the tolerance window", () => {
    expect(sessionJwtDivergenceWarning({
      sessionTimeoutHours: 24,
      jwtExpiresIn: 86_400 + SESSION_JWT_DIVERGENCE_TOLERANCE_SEC,
    },),).toBeNull();
  });

  test("builds a warning naming both knobs when they diverge", () => {
    const warning = sessionJwtDivergenceWarning({ sessionTimeoutHours: 1, jwtExpiresIn: 86_400, },);
    expect(warning,).toContain("sessionTimeoutHours",);
    expect(warning,).toContain("jwtExpiresIn",);
    expect(warning,).toContain("86400",);
  });

  test("skips the check when a knob is missing from a partial config", () => {
    expect(sessionJwtDivergenceWarning({ jwtExpiresIn: 3600, },),).toBeNull();
    expect(sessionJwtDivergenceWarning({ sessionTimeoutHours: 24, },),).toBeNull();
  });

  test("validateAuthSafety logs the warning when the knobs diverge", () => {
    const warnings: string[] = [];
    const stub: Logger = {
      trace() {},
      debug() {},
      info() {},
      warn(message,) {
        warnings.push(String(typeof message === "string" ? message : JSON.stringify(message,),),);
      },
      error() {},
      fatal() {},
      child() {
        return stub;
      },
      addTransport() {},
      setBindings() {},
      setLevel() {},
      async flush() {},
    };

    const previous = getLogger();
    setGlobalLogger(stub,);
    try {
      validateAuthSafety(authConfig({ required: false, sessionTimeoutHours: 1, jwtExpiresIn: 86_400, },),);
    } finally {
      setGlobalLogger(previous,);
    }

    expect(warnings.some((w,) => w.includes("sessionTimeoutHours",) && w.includes("jwtExpiresIn",)),).toBe(true,);
  });

  test("validateAuthSafety stays silent when the knobs agree", () => {
    const warnings: string[] = [];
    const stub: Logger = {
      trace() {},
      debug() {},
      info() {},
      warn(message,) {
        warnings.push(String(typeof message === "string" ? message : JSON.stringify(message,),),);
      },
      error() {},
      fatal() {},
      child() {
        return stub;
      },
      addTransport() {},
      setBindings() {},
      setLevel() {},
      async flush() {},
    };

    const previous = getLogger();
    setGlobalLogger(stub,);
    try {
      validateAuthSafety(authConfig({ required: false, },),);
    } finally {
      setGlobalLogger(previous,);
    }

    expect(warnings,).toEqual([],);
  });
});
