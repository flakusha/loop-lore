// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { createLogger, getLogger, type Logger, setGlobalLogger, } from "@loop-lore/core/logger";
import { afterEach, beforeEach, } from "bun:test";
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
const GLOBAL_KEYS = ["document", "addEventListener", "CustomEvent", "htmx", "Alpine",] as const;
type GuardKey = (typeof GLOBAL_KEYS)[number];
type Snapshot = {
  values: Record<GuardKey, unknown>;
  present: Record<GuardKey, boolean>;
  logger: Logger | null;
};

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
