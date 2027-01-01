// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Precedence + isolation tests for the XDG state root. All cases inject an
// explicit env record, so they never touch process.env and are immune to
// module-evaluation order (DATA_DIR freezes at first import).
import { beforeEach, describe, expect, spyOn, test, } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  APP_STATE_DIR_NAME,
  DEFAULT_INSTANCE_SLUG,
  findFirstLegacyDb,
  findLegacyDb,
  getEffectiveServerBind,
  LEGACY_DATA_DIR,
  LEGACY_DATA_DIRS,
  portWithoutInstanceWarning,
  resetEffectiveServerBindForTests,
  resetPortWarningForTests,
  resolveDbPath,
  resolveInstanceDir,
  resolveInstanceSlug,
  resolveInstanceSlugOrNull,
  resolveStateRoot,
  sanitizeInstanceSlug,
  setEffectiveServerBind,
  SQLITE_FILE_NAME,
  type StateEnv,
} from "./state-dir";

// Other suites may leave a process-wide effective bind behind; start clean.
beforeEach(() => {
  resetEffectiveServerBindForTests();
},);

describe("resolveStateRoot", () => {
  test("LOOP_LORE_STATE_DIR wins over everything", () => {
    const env: StateEnv = {
      LOOP_LORE_STATE_DIR: "/srv/custom-state",
      XDG_STATE_HOME: "/xdg",
    };

    expect(resolveStateRoot(env,),).toBe("/srv/custom-state",);
  });

  test("XDG_STATE_HOME appends the app dir name", () => {
    expect(resolveStateRoot({ XDG_STATE_HOME: "/xdg", },),).toBe(
      path.join("/xdg", APP_STATE_DIR_NAME,),
    );
  });

  test("blank XDG_STATE_HOME falls back to ~/.local/state", () => {
    for (const env of [{}, { XDG_STATE_HOME: "", }, { XDG_STATE_HOME: "   ", },] as StateEnv[]) {
      expect(resolveStateRoot(env, "linux",),).toBe(
        path.join(os.homedir(), ".local", "state", APP_STATE_DIR_NAME,),
      );
    }
  });

  test("darwin uses Application Support", () => {
    expect(resolveStateRoot({}, "darwin",),).toBe(
      path.join(os.homedir(), "Library", "Application Support", APP_STATE_DIR_NAME,),
    );
  });

  test("win32 uses LOCALAPPDATA", () => {
    expect(resolveStateRoot({ LOCALAPPDATA: "C:\\Local", }, "win32",),).toBe(
      path.join("C:\\Local", APP_STATE_DIR_NAME,),
    );
  });

  test("win32 falls back to APPDATA", () => {
    expect(resolveStateRoot({ APPDATA: "C:\\Roaming", }, "win32",),).toBe(
      path.join("C:\\Roaming", APP_STATE_DIR_NAME,),
    );
  });

  test("env overrides win on any platform", () => {
    expect(resolveStateRoot({ LOOP_LORE_STATE_DIR: "/srv/x", }, "darwin",),).toBe("/srv/x",);
    expect(resolveStateRoot({ XDG_STATE_HOME: "/xdg", }, "win32",),).toBe(
      path.join("/xdg", APP_STATE_DIR_NAME,),
    );
  });
});

describe("resolveInstanceSlugOrNull", () => {
  test("returns the pinned instance slug", () => {
    expect(resolveInstanceSlugOrNull({ LOOP_LORE_INSTANCE: "canary", PORT: "0", },),).toBe("canary",);
  });

  test("falls back to the default slug without PORT", () => {
    expect(resolveInstanceSlugOrNull({},),).toBe(DEFAULT_INSTANCE_SLUG,);
  });

  test("returns null on an ephemeral port without a pinned instance", () => {
    expect(resolveInstanceSlugOrNull({ PORT: "0", },),).toBeNull();
  });
});

describe("resolveInstanceSlug", () => {
  test("explicit LOOP_LORE_INSTANCE wins over PORT", () => {
    expect(
      resolveInstanceSlug({ LOOP_LORE_INSTANCE: "canary", PORT: "4000", },),
    ).toBe("canary",);
  });

  test("PORT degrades to a port slug", () => {
    expect(resolveInstanceSlug({ PORT: "4000", },),).toBe("port-4000",);
  });

  test("neither set degrades to the default slug", () => {
    expect(resolveInstanceSlug({},),).toBe(DEFAULT_INSTANCE_SLUG,);
  });

  test("sanitization keeps slugs to one safe path segment", () => {
    expect(sanitizeInstanceSlug("a/b\\c:e",),).toBe("a-b-c-e",);
    expect(sanitizeInstanceSlug("..",),).toBe(DEFAULT_INSTANCE_SLUG,);
    expect(sanitizeInstanceSlug(".",),).toBe(DEFAULT_INSTANCE_SLUG,);
    expect(sanitizeInstanceSlug("   ",),).toBe(DEFAULT_INSTANCE_SLUG,);
    expect(resolveInstanceSlug({ LOOP_LORE_INSTANCE: "../../etc", },),).not.toContain("/",);
  });
});

describe("resolveInstanceSlug effective server bind", () => {
  test("effective server port beats PORT env, PORT beats default", () => {
    expect(resolveInstanceSlug({}, { port: 7169, },),).toBe("port-7169",);
    expect(resolveInstanceSlug({ PORT: "4000", }, { port: 7169, },),).toBe("port-7169",);
    expect(resolveInstanceSlug({ PORT: "4000", },),).toBe("port-4000",);
  });

  test("explicit LOOP_LORE_INSTANCE still wins over the effective bind", () => {
    expect(
      resolveInstanceSlug({ LOOP_LORE_INSTANCE: "canary", }, { port: 7169, host: "0.0.0.0", },),
    ).toBe("canary",);
  });

  test("non-default bind host qualifies the slug; default host does not", () => {
    expect(resolveInstanceSlug({}, { port: 3000, host: "0.0.0.0", },),).toBe("port-3000-0.0.0.0",);
    expect(resolveInstanceSlug({}, { port: 3000, host: "localhost", },),).toBe("port-3000",);
    expect(resolveInstanceSlug({ PORT: "3000", HOST: "0.0.0.0", },),).toBe("port-3000-0.0.0.0",);
    expect(resolveInstanceSlug({ PORT: "3000", HOST: "localhost", },),).toBe("port-3000",);
  });

  test("port 0 fails loud unless an explicit instance is set", () => {
    expect(() => resolveInstanceSlug({ PORT: "0", },)).toThrow(/LOOP_LORE_INSTANCE|--instance/,);
    expect(() => resolveInstanceSlug({}, { port: 0, },)).toThrow(/explicit instance/,);
    expect(resolveInstanceSlug({ LOOP_LORE_INSTANCE: "stable", PORT: "0", }, { port: 0, },),).toBe(
      "stable",
    );
  });

  test("portWithoutInstanceWarning is a single line naming the selected dir", () => {
    const warning = portWithoutInstanceWarning({ PORT: "4000", },);
    expect(warning,).toBeDefined();
    expect(warning,).not.toContain("\n",);
    expect(warning,).toContain("port-4000",);
    expect(portWithoutInstanceWarning({},),).toBeUndefined();
    expect(portWithoutInstanceWarning({ PORT: "4000", LOOP_LORE_INSTANCE: "x", },),).toBeUndefined();
  });

  test("portWithoutInstanceWarning stays silent when the server bind selected the dir", () => {
    // PORT+server disagreement: the slug comes from the bind (port-7169), so a
    // warning naming port-4000 would point at the wrong dir.
    expect(portWithoutInstanceWarning({ PORT: "4000", }, { port: 7169, },),).toBeUndefined();
    expect(portWithoutInstanceWarning({}, { port: 7169, },),).toBeUndefined();
    expect(portWithoutInstanceWarning({ PORT: "4000", }, { port: "7169", host: "0.0.0.0", },),).toBeUndefined();
    // A blank server port is unset — PORT still selects, so the warning still fires.
    expect(portWithoutInstanceWarning({ PORT: "4000", }, { port: "", },),).toContain("port-4000",);
  });

  test("resolveInstanceSlug warns once per process on stderr", () => {
    resetPortWarningForTests();
    const warn = spyOn(process.stderr, "write",).mockImplementation(() => true);
    try {
      resolveInstanceSlug({ PORT: "4000", },);
      resolveInstanceSlug({ PORT: "4000", },);
      expect(warn,).toHaveBeenCalledTimes(1,);
      expect(String(warn.mock.calls[0]?.[0],),).toContain("port-4000",);
    } finally {
      warn.mockRestore();
    }
  });

  test("resolveInstanceSlug with a disagreeing PORT stays silent and uses the bind", () => {
    resetPortWarningForTests();
    const warn = spyOn(process.stderr, "write",).mockImplementation(() => true);
    try {
      expect(resolveInstanceSlug({ PORT: "4000", }, { port: 7169, },),).toBe("port-7169",);
      expect(warn,).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("effective server bind shared across path resolvers", () => {
  test("setter unifies DB and runtime instance dirs; reset restores the no-bind default", () => {
    const env: StateEnv = { XDG_STATE_HOME: "/xdg", }; // LOOP_LORE_INSTANCE/PORT unset
    const server = { port: 3000, host: "localhost", };
    const expectedDir = path.join("/xdg", APP_STATE_DIR_NAME, "port-3000",);
    try {
      setEffectiveServerBind(server,);
      expect(getEffectiveServerBind(),).toBe(server,);
      expect(resolveInstanceDir(env,),).toBe(expectedDir,);
      expect(resolveDbPath(env, server,),).toBe(path.join(expectedDir, SQLITE_FILE_NAME,),);
      expect(path.dirname(resolveDbPath(env, server,),),).toBe(resolveInstanceDir(env,),);
      // explicit LOOP_LORE_INSTANCE still wins over the stored bind
      expect(resolveInstanceDir({ ...env, LOOP_LORE_INSTANCE: "canary", },),).toBe(
        path.join("/xdg", APP_STATE_DIR_NAME, "canary",),
      );
    } finally {
      resetEffectiveServerBindForTests();
    }

    expect(getEffectiveServerBind(),).toBeUndefined();
    // after reset, no stored bind and no env bind -> default slug
    expect(resolveInstanceDir(env,),).toBe(
      path.join("/xdg", APP_STATE_DIR_NAME, DEFAULT_INSTANCE_SLUG,),
    );

    expect(resolveDbPath(env,),).toBe(
      path.join("/xdg", APP_STATE_DIR_NAME, DEFAULT_INSTANCE_SLUG, SQLITE_FILE_NAME,),
    );
  });
});

describe("resolveDbPath precedence", () => {
  test("explicit LOOP_LORE_DB_PATH beats the XDG default", () => {
    const env: StateEnv = {
      LOOP_LORE_DB_PATH: "/tmp/explicit.db",
      XDG_STATE_HOME: "/xdg",
      LOOP_LORE_INSTANCE: "main",
      LOOP_LORE_STATE_DIR: "/override",
    };

    expect(resolveDbPath(env,),).toBe("/tmp/explicit.db",);
  });

  test("default is the per-instance sqlite file under the state root", () => {
    const env: StateEnv = { XDG_STATE_HOME: "/xdg", PORT: "4001", };
    expect(resolveDbPath(env,),).toBe(
      path.join("/xdg", APP_STATE_DIR_NAME, "port-4001", SQLITE_FILE_NAME,),
    );
  });

  test("two instances never share a sqlite file", () => {
    const base: StateEnv = { XDG_STATE_HOME: "/xdg", };
    const a = resolveDbPath({ ...base, PORT: "3000", },);
    const b = resolveDbPath({ ...base, PORT: "3001", },);
    const named = resolveDbPath({ ...base, LOOP_LORE_INSTANCE: "stable", PORT: "9999", },);
    expect(new Set([a, b, named,],).size,).toBe(3,);
    // Same inputs, same file — deterministic, no accidental uniqueness.
    expect(resolveDbPath({ ...base, PORT: "3000", },),).toBe(a,);
    expect(resolveInstanceDir({ ...base, PORT: "3000", },),).toBe(path.dirname(a,),);
  });
});

describe("findLegacyDb", () => {
  test("returns the legacy db when it exists and differs from the live path", () => {
    const legacyDir = mkdtempSync(path.join(os.tmpdir(), "ll-legacy-",),);
    try {
      const legacyDb = path.join(legacyDir, SQLITE_FILE_NAME,);
      writeFileSync(legacyDb, "fake-sqlite",);
      expect(findLegacyDb(legacyDir, "/xdg/loop-lore/default/loop-lore.db",),).toBe(legacyDb,);
    } finally {
      rmSync(legacyDir, { recursive: true, force: true, },);
    }
  });

  test("null when the legacy db is absent or IS the live path", () => {
    const legacyDir = mkdtempSync(path.join(os.tmpdir(), "ll-legacy-",),);
    try {
      expect(findLegacyDb(legacyDir, "/xdg/loop-lore/default/loop-lore.db",),).toBeNull();
      const live = path.join(legacyDir, SQLITE_FILE_NAME,);
      writeFileSync(live, "fake-sqlite",);
      expect(findLegacyDb(legacyDir, live,),).toBeNull();
    } finally {
      rmSync(legacyDir, { recursive: true, force: true, },);
    }
  });

  test("LEGACY_DATA_DIR still names the pre-XDG repo-local dir", () => {
    expect(LEGACY_DATA_DIR.endsWith(path.join("packages", "core", "loop-lore-data",),),).toBe(true,);
  });
});

describe("findFirstLegacyDb", () => {
  test("returns the first existing db across candidate dirs, skipping the live path", () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), "ll-legacy-empty-",),);
    const legacy = mkdtempSync(path.join(os.tmpdir(), "ll-legacy-full-",),);
    try {
      const legacyDb = path.join(legacy, SQLITE_FILE_NAME,);
      writeFileSync(legacyDb, "fake-sqlite",);
      expect(findFirstLegacyDb("/xdg/loop-lore/default/loop-lore.db", [empty, legacy,],),).toBe(legacyDb,);
      expect(findFirstLegacyDb("/xdg/loop-lore/default/loop-lore.db", [empty,],),).toBeNull();
      expect(findFirstLegacyDb(legacyDb, [empty, legacy,],),).toBeNull();
    } finally {
      rmSync(empty, { recursive: true, force: true, },);
      rmSync(legacy, { recursive: true, force: true, },);
    }
  });

  test("default candidates cover the historical repo-root locations", () => {
    expect(LEGACY_DATA_DIRS,).toContain(LEGACY_DATA_DIR,);
    expect(LEGACY_DATA_DIRS.some((dir,) => dir.endsWith(path.join("loop-lore-data",),) && !dir.includes("packages",)),)
      .toBe(true,);

    expect(LEGACY_DATA_DIRS.some((dir,) => dir.endsWith(path.sep + "data",)),).toBe(true,);
  });
});

describe("sanitizeInstanceSlug", () => {
  test("normal slugs pass through", () => {
    expect(sanitizeInstanceSlug("my-instance",),).toBe("my-instance",);
    expect(sanitizeInstanceSlug("port-4000",),).toBe("port-4000",);
  });

  test(".. collapses to default", () => {
    expect(sanitizeInstanceSlug("..",),).toBe(DEFAULT_INSTANCE_SLUG,);
  });

  test("..foo collapses leading dots", () => {
    expect(sanitizeInstanceSlug("..foo",),).toBe("foo",);
  });

  test("trailing dots are stripped", () => {
    expect(sanitizeInstanceSlug("foo.",),).toBe("foo",);
    expect(sanitizeInstanceSlug("foo..",),).toBe("foo",);
  });

  test("trailing spaces are stripped", () => {
    expect(sanitizeInstanceSlug("foo ",),).toBe("foo",);
  });

  test("path separators become dashes", () => {
    expect(sanitizeInstanceSlug("a/b\\c:e",),).toBe("a-b-c-e",);
  });

  test("empty string becomes default", () => {
    expect(sanitizeInstanceSlug("",),).toBe(DEFAULT_INSTANCE_SLUG,);
    expect(sanitizeInstanceSlug("   ",),).toBe(DEFAULT_INSTANCE_SLUG,);
  });
});
