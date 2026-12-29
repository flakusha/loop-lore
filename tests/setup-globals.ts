// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { createLogger, getLogger, type Logger, setGlobalLogger, } from "@loop-lore/core/logger";
import { afterEach, beforeEach, } from "bun:test";
import { getSmk, initSmk, } from "../src/crypto/smk";
import { TEST_SMK_CONFIG, } from "../src/test-utils/encryption";
import { ISOLATED, } from "../src/test-utils/isolate-only";

// tests/setup-globals.ts
//
// Browser globals for frontend Alpine tests.
// Loaded via bunfig.toml [test] preload — runs before any import.

// Redirect the production DB path to a tmpdir before any module imports `@/db`.
// The previous default of `<repo>/loop-lore-data/loop-lore.db` caused every test run
// to materialize a 2+ MB SQLite file in the repo (BUG-eager-db-init-creates-on-disk-db-on-test-import).
// Production callers go through `src/db/index.ts` which still defaults to DATA_DIR for the
// actual server, so this only affects test workers.

if (typeof process !== "undefined") {
  // The agent harness may export NO_COLOR=1; color-pinning suites assert theme
  // escapes, so tests run with color on. A suite exercising the opt-out sets
  // it itself and restores it.
  delete process.env.NO_COLOR;

  // Solo/demo auth is allowed only in dev run mode with the auth environment
  // unset. Test workers opt in globally; policy tests override these per test.
  process.env.LOOP_LORE_RUN_MODE ??= "dev";
  delete process.env.AUTH_REQUIRED;

  const { mkdtempSync, rmSync, } = await import("node:fs");
  const { dirname, join, } = await import("node:path");
  const { appTmpRoot, } = await import("../src/test-utils/tmp-root");
  const testRoot = appTmpRoot("test",);
  // ponytail: bare tmpdir() fixtures and appTmpRoot(subsystem) share one
  // machine-temp tree. LOOP_LORE_TMP_ROOT stays the BASE so a second call
  // still resolves <base>/loop-lore/<subsystem>, never a double-nested path.
  process.env.TMPDIR = testRoot;
  process.env.LOOP_LORE_TMP_ROOT = dirname(dirname(testRoot,),);
  if (!process.env.LOOP_LORE_DB_PATH) {
    const dir = mkdtempSync(join(testRoot, "db-",),);
    process.env.LOOP_LORE_DB_PATH = join(dir, "loop-lore-test.db",);
    const release = () => {
      try {
        rmSync(dir, { recursive: true, force: true, },);
      } catch {
        // Best-effort test scratch cleanup.
      }
    };
    process.on("exit", release,);
    // Gate-timeout kills workers with SIGTERM before SIGKILL; release there too.
    process.on("SIGTERM", () => {
      release();
      process.exit(143,);
    },);
  }
  // Same redirect for async-store spill files: without it, test workers that
  // complete oversized async jobs through server-boot paths spill into the
  // real instance root (~/.local/state/loop-lore/default/spill/<pid>/),
  // leaking hundreds of MB per check run that nothing ever prunes.
  // Redirect the default instance state root so tests never write into the
  // real default instance (~/.local/state/loop-lore). Mirrors the spill block.
  if (!process.env.LOOP_LORE_STATE_DIR) {
    const stateDir = mkdtempSync(join(testRoot, "state-",),);
    process.env.LOOP_LORE_STATE_DIR = stateDir;
    process.env.XDG_STATE_HOME = stateDir;
    const releaseState = () => {
      try {
        rmSync(stateDir, { recursive: true, force: true, },);
      } catch {
        // Best-effort test scratch cleanup.
      }
    };
    process.on("exit", releaseState,);
    process.on("SIGTERM", () => {
      releaseState();
      process.exit(143,);
    },);
  }
  // Keep test asset roots repo-local: boot-asset suites stub cwd-relative
  // dist/public paths, while LOOP_LORE_STATE_DIR makes resolveAssetRoots()
  // point at the temp instance state dir.
  process.env.LOOP_LORE_ASSET_OUTPUT_DIR ??= join(import.meta.dir, "..", "dist",);
  if (!process.env.LOOP_LORE_SPILL_DIR) {
    const spillDir = mkdtempSync(join(testRoot, "spill-",),);
    process.env.LOOP_LORE_SPILL_DIR = spillDir;
    const releaseSpill = () => {
      try {
        rmSync(spillDir, { recursive: true, force: true, },);
      } catch {
        // Best-effort test scratch cleanup.
      }
    };
    process.on("exit", releaseSpill,);
    process.on("SIGTERM", () => {
      releaseSpill();
      process.exit(143,);
    },);
  }
}
if (typeof globalThis.document === "undefined") {
  (globalThis as any).document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    querySelector: () => null,
    createElement: (tag: string,) => ({
      style: {},
      value: "",
      tagName: tag.toUpperCase(),
      scrollHeight: 20,
    }),
  };
}

if (typeof globalThis.addEventListener === "undefined") {
  (globalThis as any).addEventListener = () => {};
}

if (typeof globalThis.CustomEvent === "undefined") {
  (globalThis as any).CustomEvent = class extends Event {
    detail: unknown;
    constructor(type: string, opts?: CustomEventInit,) {
      super(type, opts,);
      this.detail = opts?.detail;
    }
  };
}

if (typeof (globalThis as any).htmx === "undefined") {
  (globalThis as any).htmx = { process: () => {}, };
}

if (typeof (globalThis as any).Alpine === "undefined") {
  (globalThis as any).Alpine = { store: () => {}, initTree: () => {}, };
}

// ponytail: serial-mode guard restores only the globals this preload owns and
// the root logger. `mock.module` registry leaks and module-level capability
// singletons still need --isolate; this is a leak damper, not full isolation.
// No-op under --isolate/--parallel: each file re-runs the preload and owns its
// own globals, so capture/restore would be a pointless extra hook pair.
const GUARD_KEY = "__loopLoreSetupGlobalsGuard";
const GLOBAL_KEYS = [
  "document",
  "addEventListener",
  "CustomEvent",
  "htmx",
  "Alpine",
  // Server-injected catalog + theme registry: a suite that loads the real
  // catalog (i18n.test-helper) or the theme module mutates these at import
  // time, which leaks into every later file of a shared-process run. The
  // guard is the single restore point for that leak.
  "__localeStrings",
  "__THEMES",
] as const;
type GuardKey = (typeof GLOBAL_KEYS)[number];
type Snapshot = {
  values: Record<GuardKey, unknown>;
  present: Record<GuardKey, boolean>;
  logger: Logger | null;
};

// New chats default to the `standard` tier, whose writes fail closed without
// an SMK, so a key-less state at test start is topped up with the throwaway
// key. Suites exercising the key-less path disable it in their own
// `beforeEach`/test body, which run after this hook (registered first from
// the preload) and therefore still win; registered once per process/file.
const SMK_GUARD_KEY = "__loopLoreSetupSmkGuard";
if (!(globalThis as Record<string, unknown>)[SMK_GUARD_KEY]) {
  (globalThis as Record<string, unknown>)[SMK_GUARD_KEY] = true;
  beforeEach(async () => {
    if (!getSmk()) { await initSmk(TEST_SMK_CONFIG,); }
  },);
}

// The root logger must exist in every test process. Under --isolate the gated
// block below (and its afterEach logger restore) never runs, so without this
// code under test that logs throws "Logger not initialized". createLogger
// builds an in-memory logger with a console transport only — no file I/O.
// `createLogger` only claims the root slot when it is unset, so in the
// non-isolate mode where the gated block owns restore semantics, an already-
// initialized root is left untouched and behaviour is unchanged.
if (!(globalThis as Record<string, unknown>)[GUARD_KEY]) {
  try {
    getLogger();
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("Logger not initialized",)) {
      throw error;
    }
    setGlobalLogger(createLogger({ level: "error", },),);
  }
}

if (!ISOLATED && !(globalThis as Record<string, unknown>)[GUARD_KEY]) {
  (globalThis as Record<string, unknown>)[GUARD_KEY] = true;
  const globals = globalThis as Record<string, unknown>;
  let snapshot: Snapshot | null = null;

  beforeEach(() => {
    const values = {} as Record<GuardKey, unknown>;
    const present = {} as Record<GuardKey, boolean>;
    for (const key of GLOBAL_KEYS) {
      present[key] = key in globals;
      values[key] = globals[key];
    }
    let logger: Logger | null = null;
    try {
      logger = getLogger();
    } catch {
      // No root logger yet is a valid state; restore adds a quiet real one.
    }
    snapshot = { values, present, logger, };
  },);

  afterEach(() => {
    if (!snapshot) { return; }
    for (const key of GLOBAL_KEYS) {
      if (snapshot.present[key]) { globals[key] = snapshot.values[key]; }
      else { delete globals[key]; }
    }
    // Real logger, not a partial `as unknown as Logger` stub: every interface
    // method exists, so a future Logger method cannot leak a stub-shaped gap.
    setGlobalLogger(snapshot.logger ?? createLogger({ level: "error", },),);
    snapshot = null;
  },);
}
