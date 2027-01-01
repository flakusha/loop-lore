// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { ageGateConfig, initAgeGate, } from "../../../../src/age-gate/controller";
import {
  configureAssistantQuota,
  enforceQuota,
  QuotaExceededError,
} from "../../../../src/assistant/quota/engine";
import { quotaStorageOptions, } from "../../../../src/assistant/quota/storage";
import {
  getRuntimeNsfwConfig,
  initNsfwRuntimeConfig,
  resetNsfwRuntimeConfig,
} from "../../../../src/nsfw/runtime-config";
import { createLogger, getLogger, type LogLevel, setGlobalLogger, } from "../logger";
import {
  applyConfigChange,
  applyConfigWrite,
  classifyConfigPath,
  type ConfigChange,
  initConfigHotApply,
  onConfigChange,
  resetConfigHotApply,
} from "./hot-apply";
import { applyHotConfig, } from "./hot-apply-consumers";
import { createConfigSchema, } from "./schema-class";
import type { Config, } from "./schema/config";
import { AGE_GATE_DEFAULTS, } from "./sections/age-gate";
import { ASSISTANT_QUOTA_DEFAULTS, } from "./sections/assistant";

function makeConfig(): Config {
  return structuredClone(createConfigSchema().defaults,) as Config;
}

beforeEach(() => {
  // Force a known permissive root so a level change is observable, and wire
  // the live consumer exactly the way src/server/start.ts does.
  setGlobalLogger(createLogger({ level: "debug", },),);
  initConfigHotApply(makeConfig(),);
  onConfigChange(applyHotConfig,);
},);

afterEach(() => {
  resetConfigHotApply();
  resetNsfwRuntimeConfig();
  // applyHotConfig writes ageGate.* hot paths into the process-wide runtime
  // store. Without this re-seed, a test that hot-applies ageGate.enabled=true
  // leaves the gate enabled for every later file in the worker, and their
  // POST /api/chats requests are rejected with 403 (age gate not passed).
  initAgeGate({ ...AGE_GATE_DEFAULTS, },);
  // Same for assistant.quota*: re-seed the quota window so a later file does
  // not inherit this file's 7-unit test limit.
  configureAssistantQuota({
    windowMs: ASSISTANT_QUOTA_DEFAULTS.quotaWindowMs,
    limitPerWindow: ASSISTANT_QUOTA_DEFAULTS.quotaLimitPerWindow,
  },);

  getLogger().setLevel("error",);
},);

describe("classifyConfigPath", () => {
  test("registry entries are hot-applicable", () => {
    expect(classifyConfigPath("logging.level",),).toBe("hot",);
    expect(classifyConfigPath("nsfw.allowNsfw",),).toBe("hot",);
    expect(classifyConfigPath("ageGate.enabled",),).toBe("hot",);
  });

  test("restart-required bindings default to restart", () => {
    expect(classifyConfigPath("default_provider",),).toBe("restart",);
    expect(classifyConfigPath("default_model",),).toBe("restart",);
    expect(classifyConfigPath("registration_open",),).toBe("restart",);
  });
});

describe("applyConfigChange", () => {
  test("first call after init seeds the snapshot without emitting", () => {
    const changes: ConfigChange[] = [];
    onConfigChange((change,) => {
      changes.push(change,);
    },);

    const change = applyConfigChange("boot", makeConfig(),);
    expect(changes.length,).toBe(0,);
    expect(change.changedPaths,).toEqual([],);
    expect(change.requiresRestart,).toBe(false,);
  });

  test("diffs changed leaves and classifies them", () => {
    const config = makeConfig();
    config.logging.level = "warn" as LogLevel;
    config.nsfw.allowNsfw = false;
    const change = applyConfigChange("logging", config,);
    expect(change.changedPaths,).toContain("logging.level",);
    expect(change.changedPaths,).toContain("nsfw.allowNsfw",);
    expect(change.hotPaths,).toContain("logging.level",);
    expect(change.hotPaths,).toContain("nsfw.allowNsfw",);
    expect(change.requiresRestart,).toBe(false,);
  });

  test("subscribers receive the change", () => {
    const seen: ConfigChange[] = [];
    onConfigChange((change,) => {
      seen.push(change,);
    },);

    const config = makeConfig();
    config.ageGate.enabled = true;
    applyConfigChange("age-gate", config,);
    expect(seen.length,).toBe(1,);
    const first = seen[0];
    expect(first?.domain,).toBe("age-gate",);
    expect(first?.hotPaths,).toContain("ageGate.enabled",);
  });
});

describe("applyHotConfig", () => {
  test("applies logging.level live without a restart", async () => {
    const entries: number[] = [];
    getLogger().addTransport({
      name: "probe",
      write: async (entry,) => {
        entries.push(entry.level,);
      },
      flush: async () => {},
    },);

    const config = makeConfig();
    config.logging.level = "error";
    applyConfigChange("logging", config,);

    getLogger().debug("suppressed",);
    getLogger().error("emitted",);
    await getLogger().flush();

    expect(entries,).not.toContain(10,);
    expect(entries,).toContain(40,);
  });

  test("children created before setLevel see the new level", async () => {
    const entries: number[] = [];
    const root = getLogger();
    const child = root.child({ module: "test", },);
    child.addTransport({
      name: "probe",
      write: async (entry,) => {
        entries.push(entry.level,);
      },
      flush: async () => {},
    },);

    root.setLevel("error",);

    child.debug("suppressed",);
    child.error("emitted",);
    await child.flush();

    expect(entries,).not.toContain(10,);
    expect(entries,).toContain(40,);
  });

  test("children created before setLevel see the new level", async () => {
    const entries: number[] = [];
    const root = getLogger();
    const child = root.child({ module: "test", },);
    child.addTransport({
      name: "probe",
      write: async (entry,) => {
        entries.push(entry.level,);
      },
      flush: async () => {},
    },);

    root.setLevel("error",);

    child.debug("suppressed",);
    child.error("emitted",);
    await child.flush();

    expect(entries,).not.toContain(10,);
    expect(entries,).toContain(40,);
  });

  test("applies only the changed ageGate file path", () => {
    const config = makeConfig();
    config.ageGate.enabled = true;
    applyConfigChange("age-gate", config,);
    expect(ageGateConfig.get(),).toEqual({
      ...AGE_GATE_DEFAULTS,
      enabled: true,
    },);
  });

  test("applies nsfw.allowNsfw live", () => {
    const config = makeConfig();
    config.nsfw.allowNsfw = false;
    applyConfigChange("nsfw", config,);
    expect(getRuntimeNsfwConfig().allowNsfw,).toBe(false,);
  });

  test("applies assistant quota limits live", () => {
    const config = makeConfig();
    config.assistant.quotaWindowMs = 60_000;
    config.assistant.quotaLimitPerWindow = 7;
    applyConfigChange("assistant", config,);

    // The runtime store the commands read through enforceQuota now enforces
    // the configured limit: 8 units > 7-unit window → denial.
    expect(() => enforceQuota("quota-cfg-user", "adapt",)).toThrow(QuotaExceededError,);
    expect(quotaStorageOptions(),).toEqual({ windowMs: 60_000, limitPerWindow: 7, },);
  });
});

describe("applyConfigWrite", () => {
  test("hot path applies live and returns true", () => {
    const applied = applyConfigWrite("ageGate.enabled", "true",);
    expect(applied,).toBe(true,);
    expect(ageGateConfig.get().enabled,).toBe(true,);
  });

  test("system_config write of minimumAge keeps enabled=true", () => {
    initAgeGate({ ...AGE_GATE_DEFAULTS, enabled: true, },);

    expect(applyConfigWrite("ageGate.minimumAge", "21",),).toBe(true,);
    expect(ageGateConfig.get(),).toEqual({
      ...AGE_GATE_DEFAULTS,
      enabled: true,
      minimumAge: 21,
    },);
  });

  test("an admin age-gate override survives a config-file reload", () => {
    initAgeGate(makeConfig().ageGate,);
    expect(applyConfigWrite("ageGate.enabled", "true",),).toBe(true,);

    const reloaded = makeConfig();
    reloaded.ageGate.minimumAge = 21;
    applyConfigChange("config", reloaded,);

    expect(ageGateConfig.get(),).toEqual({
      ...AGE_GATE_DEFAULTS,
      enabled: true,
      minimumAge: 21,
    },);
  });

  test("coerces string value to the leaf type", () => {
    const applied = applyConfigWrite("nsfw.allowNsfw", "false",);
    expect(applied,).toBe(true,);
    expect(getRuntimeNsfwConfig().allowNsfw,).toBe(false,);
  });

  test("restart-required key returns false and does not emit", () => {
    const changes: ConfigChange[] = [];
    const unsub = onConfigChange((c,) => {
      changes.push(c,);
    },);

    const applied = applyConfigWrite("server.port", "8080",);
    expect(applied,).toBe(false,);
    expect(changes.length,).toBe(0,);
    unsub();
  });

  test("no snapshot returns false", () => {
    resetConfigHotApply();
    const applied = applyConfigWrite("logging.level", "error",);
    expect(applied,).toBe(false,);
  });

  test("an admin NSFW override survives a config-file reload", () => {
    const config = makeConfig();
    initNsfwRuntimeConfig(config.nsfw,);

    // The admin turns NSFW off from the panel (persisted in `system_config`).
    expect(applyConfigWrite("nsfw.allowNsfw", "false",),).toBe(true,);
    expect(getRuntimeNsfwConfig().allowNsfw,).toBe(false,);

    // An unrelated config-file reload re-reads the file — it still says true.
    const reloaded = makeConfig();
    const change = applyConfigChange("nsfw", reloaded,);

    expect(getRuntimeNsfwConfig().allowNsfw,).toBe(false,);
    expect(change.changedPaths,).not.toContain("nsfw.allowNsfw",);
  });

  test("a second admin write still carries the first override in the emitted snapshot", () => {
    initConfigHotApply(makeConfig(),);
    const changes: ConfigChange[] = [];
    const unsub = onConfigChange((change,) => {
      changes.push(change,);
    },);

    expect(applyConfigWrite("ageGate.enabled", "true",),).toBe(true,);
    expect(applyConfigWrite("ageGate.minimumAge", "21",),).toBe(true,);

    const last = changes.at(-1,);
    expect(last?.config.ageGate.enabled,).toBe(true,);
    expect(last?.config.ageGate.minimumAge,).toBe(21,);
    unsub();
  });

  test("sequential writes: second wins, no lost update, live config after each", () => {
    expect(applyConfigWrite("ageGate.enabled", "true",),).toBe(true,);
    expect(ageGateConfig.get().enabled,).toBe(true,);

    expect(applyConfigWrite("ageGate.minimumAge", "21",),).toBe(true,);
    expect(ageGateConfig.get().minimumAge,).toBe(21,);
    // The first write is not lost by the second.
    expect(ageGateConfig.get().enabled,).toBe(true,);

    // The same key twice: the later value wins.
    expect(applyConfigWrite("ageGate.minimumAge", "18",),).toBe(true,);
    expect(ageGateConfig.get().minimumAge,).toBe(18,);
  });

  test("a write after a config-file reload does not lose the earlier admin override", () => {
    expect(applyConfigWrite("assistant.quotaWindowMs", "60000",),).toBe(true,);
    expect(quotaStorageOptions().windowMs,).toBe(60_000,);

    // The file watcher can fire between two admin writes; the persisted
    // override is not superseded by it.
    applyConfigChange("config", makeConfig(),);

    expect(applyConfigWrite("assistant.quotaLimitPerWindow", "7",),).toBe(true,);
    expect(quotaStorageOptions(),).toEqual({ windowMs: 60_000, limitPerWindow: 7, },);
  });
});
