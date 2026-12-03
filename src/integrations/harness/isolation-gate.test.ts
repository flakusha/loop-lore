// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * isolation-gate tests. Pure verdict tests — no DB, no subprocesses, no
 * shared state; each case builds its own config literal.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { type HarnessConfig, } from "../../config/schema/harness";
import {
  harnessAdminSettings,
  initHarnessAdminSettings,
  resetHarnessAdminSettings,
} from "./admin-settings";
import {
  admitThreadBinding,
  assertHarnessExecution,
  type HarnessIsolationVerdict,
  type HarnessThreadBinding,
  normalizeHarnessProfileName,
} from "./isolation-gate";
import { type HarnessThreadId, } from "./thread-principal";

// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file runs against an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

const PROFILE = {
  name: "omp-main",
  command: ["omp", "--profile", "main", "acp",],
  tiers: { fast: { model: "zai/glm", capabilities: [], }, },
};

/** An enabled config with the one profile above. */
function configWith(overrides?: Partial<HarnessConfig["acp"]>,): HarnessConfig {
  return { acp: { enabled: true, profiles: [PROFILE,], ...overrides, }, };
}

/** Assert a pinned allowed verdict and return it narrowed. */
function expectAllowed(
  verdict: HarnessIsolationVerdict,
): Extract<HarnessIsolationVerdict, { unpinned: false }> {
  if (!verdict.allowed || verdict.unpinned) {
    throw new Error(`expected a pinned verdict, got ${verdict.allowed ? "unpinned" : verdict.code}`,);
  }

  return verdict;
}

/** Assert an unpinned allowed verdict and return it narrowed. */
function expectUnpinned(
  verdict: HarnessIsolationVerdict,
): Extract<HarnessIsolationVerdict, { unpinned: true }> {
  if (!verdict.allowed || !verdict.unpinned) {
    throw new Error(`expected an unpinned verdict, got ${verdict.allowed ? "pinned" : verdict.code}`,);
  }

  return verdict;
}

describe("assertHarnessExecution", () => {
  it("allows a solo principal onto a configured profile", () => {
    const verdict = expectAllowed(assertHarnessExecution({
      config: configWith(),
      role: "solo",
      userId: "user-1",
      profileName: "omp-main",
    },),);

    expect(verdict.profile,).toBe(PROFILE,);
    expect(verdict.userId,).toBe("user-1",);
    expect(verdict.profile.command,).toEqual(["omp", "--profile", "main", "acp",],);
  });

  it("allows the admin role", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "admin",
      userId: "root",
      profileName: "omp-main",
    },);

    expectAllowed(verdict,);
  });

  it("denies when the master switch is off, even for an admin", () => {
    const verdict = assertHarnessExecution({
      config: configWith({ enabled: false, },),
      role: "admin",
      userId: "root",
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "harness_disabled", },);
  });

  it("denies the moderator role", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "moderator",
      userId: "mod-1",
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "role_denied", },);
  });

  it("denies the plain user role", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "user",
      userId: "user-2",
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "role_denied", },);
  });

  it("denies anonymous callers", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: null,
      userId: null,
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "role_denied", },);
    if (verdict.allowed) { return; }
    expect(verdict.message,).toContain("anonymous",);
  });

  it("denies profile names outside the admin allowlist", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "admin",
      userId: "root",
      profileName: "evil-profile",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "profile_unknown", },);
  });

  it("denies when no profiles are configured at all", () => {
    const verdict = assertHarnessExecution({
      config: configWith({ profiles: [], },),
      role: "admin",
      userId: "root",
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "profile_unknown", },);
  });

  it("checks the master switch before the role gate", () => {
    const verdict = assertHarnessExecution({
      config: configWith({ enabled: false, },),
      role: "user",
      userId: "user-3",
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "harness_disabled", },);
  });

  it("admits the default alias without synthesizing a profile", () => {
    const verdict = expectUnpinned(assertHarnessExecution({
      config: configWith(),
      role: "solo",
      userId: "user-1",
      profileName: "default",
    },),);

    expect(verdict.unpinned,).toBe(true,);
    expect(verdict.profile,).toBeNull();
    expect(verdict.userId,).toBe("user-1",);
  });

  it("admits an omitted or empty profile name as unpinned", () => {
    for (const profileName of [undefined, "",]) {
      const verdict = expectUnpinned(assertHarnessExecution({
        config: configWith(),
        role: "admin",
        userId: "root",
        profileName,
      },),);

      expect(verdict.profile,).toBeNull();
    }
  });

  it("denies unpinned requests when no profile is configured", () => {
    for (const profileName of ["default", undefined, "",]) {
      const verdict = assertHarnessExecution({
        config: configWith({ profiles: [], },),
        role: "admin",
        userId: "root",
        profileName,
      },);

      expect(verdict,).toMatchObject({ allowed: false, code: "profile_unknown", },);
    }
  });

  it("still pins an exact name when the alias is not requested", () => {
    const verdict = expectAllowed(assertHarnessExecution({
      config: configWith(),
      role: "admin",
      userId: "root",
      profileName: "omp-main",
    },),);

    expect(verdict.unpinned,).toBe(false,);
    expect(verdict.profile,).toBe(PROFILE,);
  });

  it("keeps the gate order for the alias: disabled, then role, then profile", () => {
    expect(assertHarnessExecution({
      config: configWith({ enabled: false, },),
      role: "user",
      userId: "u",
      profileName: "default",
    },),).toMatchObject({ allowed: false, code: "harness_disabled", },);

    expect(assertHarnessExecution({
      config: configWith(),
      role: "user",
      userId: "u",
      profileName: "default",
    },),).toMatchObject({ allowed: false, code: "role_denied", },);
  });
});

describe("assertHarnessExecution — the per-thread path", () => {
  const THREAD_ROOT = "/srv/state/harness/threads/user-a/abc123";
  const MOUNT_DIR = `${THREAD_ROOT}/secrets`;

  /** A consistent thread binding for the plain user below. */
  function binding(): HarnessThreadBinding {
    return {
      principal: { id: "user-a:chat-1:actor-1" as HarnessThreadId, userId: "user-a", root: THREAD_ROOT, },
      mount: { dir: MOUNT_DIR, files: { zai: `${MOUNT_DIR}/zai.key`, }, },
    };
  }

  it("admits a plain user with a consistent thread binding", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "user",
      userId: "user-a",
      profileName: "omp-main",
      thread: binding(),
    },);

    expect(verdict.allowed,).toBe(true,);
    if (!verdict.allowed) { return; }
    expect(verdict.userId,).toBe("user-a",);
    expect(String(verdict.thread?.principal.id,),).toBe("user-a:chat-1:actor-1",);
    expect(verdict.profile?.name,).toBe("omp-main",);
  });

  it("denies a plain user WITHOUT a thread binding", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "user",
      userId: "user-a",
      profileName: "omp-main",
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "role_denied", },);
  });

  it("denies a binding whose principal belongs to another user", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "user",
      userId: "user-b",
      profileName: "omp-main",
      thread: binding(),
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "role_denied", },);
  });

  it("denies a binding whose mount lives outside the thread dir", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "user",
      userId: "user-a",
      profileName: "omp-main",
      thread: { ...binding(), mount: { dir: "/etc/secrets", files: {}, }, },
    },);

    expect(verdict,).toMatchObject({ allowed: false, code: "role_denied", },);
  });

  it("keeps the admin path thread-free", () => {
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "admin",
      userId: "root",
      profileName: "omp-main",
    },);

    expect(verdict.allowed,).toBe(true,);
    if (!verdict.allowed) { return; }
    expect(verdict.thread,).toBeUndefined();
  });

  it("reports the refusal of a binding that does not hold", () => {
    const admission = admitThreadBinding({
      config: configWith(),
      role: "user",
      userId: "user-a",
    },);

    expect(admission.admitted,).toBe(false,);
  });
});

describe("normalizeHarnessProfileName", () => {
  it("treats default, omitted and empty as unpinned", () => {
    expect(normalizeHarnessProfileName("default",),).toEqual({ pinned: false, },);
    expect(normalizeHarnessProfileName(undefined,),).toEqual({ pinned: false, },);
    expect(normalizeHarnessProfileName("",),).toEqual({ pinned: false, },);
  });

  it("treats every other string as a pinned exact name", () => {
    expect(normalizeHarnessProfileName("omp-main",),).toEqual({ pinned: true, name: "omp-main", },);
  });
});

// Resource contract: in-memory admin-settings store only — seeded in the
// case, reset in beforeEach AND afterEach so a failed case cannot leak
// store state into siblings; no DB, no subprocesses, no ports.
describe("assertHarnessExecution effective admin settings (BUG 369e695)", () => {
  beforeEach(() => {
    resetHarnessAdminSettings();
  },);

  afterEach(() => {
    resetHarnessAdminSettings();
  },);

  it("a disabled override suppresses spawn even with file enabled: true", () => {
    initHarnessAdminSettings({ enabled: true, profiles: [PROFILE,], },);
    harnessAdminSettings.update({ enabled: false, },);

    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "admin",
      userId: "u1",
      profileName: "omp-main",
    },);

    expect(verdict,).toEqual({
      allowed: false,
      code: "harness_disabled",
      message: "harness.acp.enabled is false — external harness execution is off",
    },);
  });

  it("an enabled override over a file-disabled config allows spawn", () => {
    initHarnessAdminSettings({ enabled: false, profiles: [PROFILE,], },);
    harnessAdminSettings.update({ enabled: true, },);

    const verdict = assertHarnessExecution({
      config: configWith({ enabled: false, },),
      role: "admin",
      userId: "u1",
      profileName: "omp-main",
    },);

    expectAllowed(verdict,);
  });

  it("no-downgrade: an unseeded store falls back to the file layer", () => {
    // Store deliberately unseeded (reset in beforeEach): the file config
    // governs, exactly as before the effective view existed — an unavailable
    // store never widens access.
    const verdict = assertHarnessExecution({
      config: configWith(),
      role: "admin",
      userId: "u1",
      profileName: "omp-main",
    },);

    expectAllowed(verdict,);
  });
});
