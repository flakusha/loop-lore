// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Composition-root tests (TASK-acp-composition-root-wiring): the factory
 * builds the four pieces ONCE and they share instances (the selector runs
 * over THE runtime registry/ledger/breaker), the boot singleton hands out
 * the same composed instance, a disabled config composes nothing, and the
 * production factory dispatches each profile's own flavor. Pure in-memory
 * fakes — no subprocess, parallel-safe.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { type AcpProfileConfig, type HarnessAcpConfig, HarnessFsRootRequiredError, } from "../../config/schema/harness";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { recordRanking, } from "../../models/rankings";
import { createTestDb, } from "../../test-utils/create-test-db";
import type { HarnessAcpError, HarnessAdapterCommandOptions, HarnessAdapterFactory, } from "./adapter-types";
import {
  harnessAdminSettings,
  initHarnessAdminSettings,
  resetHarnessAdminSettings,
} from "./admin-settings";
import { CodexAcpAdapter, } from "./codex";
import { fakeAdapter, type FakeAdapterLog, fakeFactory, } from "./fakes";
import { harnessAdapterFactoryFor, } from "./flavor-factories";
import { OmpAcpAdapter, } from "./omp";
import { PermissionQueue, } from "./permission-queue";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import {
  closeHarnessRuntime,
  createHarnessRuntime,
  getHarnessRuntime,
  initHarnessRuntime,
  isHarnessRuntimeComposed,
  refreshHarnessGradingScores,
  resetHarnessRuntime,
} from "./runtime";
import { UsageLedger, } from "./usage-ledger";

afterEach(() => {
  resetHarnessRuntime();
},);

// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

/**
 * A factory that fires one read-ask for a path inside `root` the moment the
 * profile connects, then hands back the ordinary fake adapter.
 * @param root - the directory the ask's path lives in
 * @returns the asking factory.
 */
function askingFactory(root: string,): HarnessAdapterFactory {
  const { factory, } = fakeFactory({ p: { models: [], reply: "ok", }, },);
  return (profile, command, opts,) => {
    opts?.onPermissionRequest?.({
      params: {
        sessionId: "s-1",
        toolCall: { toolCallId: "c-1", title: "f.txt", rawInput: { path: join(root, "f.txt",), }, },
      },
      kind: "read",
    },);

    return factory(profile, command, opts,);
  };
}

/** The decider the admin-side cases use. */
const ADMIN = { userId: "admin", isAdmin: true, };

describe("createHarnessRuntime", () => {
  it("composes the four pieces sharing instances", () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{ name: "p", command: ["fake", "p",], tiers: {}, sandboxRoot: process.cwd(), },],
    };

    const { factory, } = fakeFactory({},);
    const runtime = createHarnessRuntime({ acp, factory, },);

    expect(runtime.acp,).toBe(acp,);
    expect(runtime.registry,).toBeInstanceOf(ProfileRegistry,);
    expect(runtime.selector,).toBeInstanceOf(ProfileSelector,);
    expect(runtime.ledger,).toBeInstanceOf(UsageLedger,);
    expect(runtime.breaker,).toBeInstanceOf(ProfileBreaker,);
  });

  it("wires the selector to the runtime's own registry, ledger and breaker", async () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{
        name: "p",
        command: ["fake", "p",],
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
        tosGrayzoneAcknowledged: true,
        sandboxRoot: process.cwd(),
      },],
    };

    const { factory, } = fakeFactory({ p: { models: ["zai/flash",], reply: "ok", }, },);
    const runtime = createHarnessRuntime({ acp, factory, },);

    const turn = await runtime.selector.runTurn(
      { taskType: "chat", needsCapabilities: ["tools",], },
      "hi",
      factory,
    );

    expect(turn.profile,).toBe("p",);
    expect(turn.tier,).toBe("fast",);
    expect(turn.model,).toBe("zai/flash",);
    // The dispatch was recorded in THE runtime's ledger (a fresh ledger
    // would not know the event): the rpm window is spent at one dispatch.
    expect(runtime.ledger.check("p", { rpm: 1, },).allowed,).toBe(false,);
    expect(runtime.ledger.check("p", { rpm: 2, },).allowed,).toBe(true,);
    // And the breaker closed again on the successful turn.
    expect(runtime.breaker.allow("p",),).toBe(true,);
  });

  it("judges permission asks against the profile's configured sandboxRoot", async () => {
    const root = mkdtempSync(join(tmpdir(), "harness-runtime-sandbox-",),);
    try {
      const acp: HarnessAcpConfig = {
        enabled: true,
        profiles: [{ name: "p", command: ["fake", "p",], tiers: {}, sandboxRoot: root, },],
      };

      const runtime = createHarnessRuntime({ acp, factory: askingFactory(root,), },);
      await runtime.registry.ensureProbed("p",);
      await runtime.permissions.idle();

      // The ask's path is inside the CONFIGURED root, so it is auto-allowed
      // and never parked for a human.
      expect(runtime.permissions.pendingCount(),).toBe(0,);
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });

  it("refuses an fs-capable profile with no sandboxRoot", async () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{ name: "p", command: ["fake", "rootless",], tiers: {}, },],
    };

    const { factory, } = fakeFactory({ p: { models: [], reply: "ok", }, },);
    const runtime = createHarnessRuntime({ acp, factory, },);

    // The refusal is typed at the spawn seam and never echoes the command.
    await expect(runtime.factory("p", ["fake", "p",],),).rejects.toBeInstanceOf(HarnessFsRootRequiredError,);
    const probed = await runtime.registry.ensureProbed("p",);
    expect(probed.state,).toBe("unhealthy",);
    expect(probed.error,).toContain("sandboxRoot is required",);
  });

  it("keeps a non-fs profile without a root on its previous cwd", async () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{ name: "p", command: ["fake", "p",], tiers: {}, fs: false, },],
    };

    const seen: HarnessAdapterCommandOptions[] = [];
    const { factory, } = fakeFactory({ p: { models: [], reply: "ok", }, },);
    const runtime = createHarnessRuntime({
      acp,
      factory: (profile, command, opts,) => {
        seen.push(opts ?? {},);
        return factory(profile, command, opts,);
      },
    },);

    await runtime.registry.ensureProbed("p",);
    expect(seen[0]?.cwd,).toBe(process.cwd(),);
    expect(seen[0]?.sandboxRoot,).toBeUndefined();
    expect(seen[0]?.readTextFile,).toBeUndefined();
    expect(seen[0]?.writeTextFile,).toBeUndefined();
  });

  it("resolves each profile's own flavor through the production factory", () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [
        { name: "omp-main", command: ["omp",], tiers: {}, },
        { name: "codex-sub", command: ["codex",], tiers: {}, harness: "codex", },
      ],
    };

    const factory = harnessAdapterFactoryFor(acp,);

    expect(factory("omp-main", ["omp",],),).toBeInstanceOf(OmpAcpAdapter,);
    expect(factory("codex-sub", ["codex",],),).toBeInstanceOf(CodexAcpAdapter,);
    // A CONFIGURED flavor with no shipped adapter is the guarded case.
    const unknownFlavor = {
      name: "bedrock-p",
      command: ["x",],
      tiers: {},
      harness: "bedrock",
    } as unknown as AcpProfileConfig;

    expect(
      () => harnessAdapterFactoryFor({ enabled: true, profiles: [unknownFlavor,], },)("bedrock-p", ["x",],),
    ).toThrow(/no ACP adapter factory/,);
  });

  it("throws when invoked with a profile name absent from the config", () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{ name: "omp-main", command: ["omp",], tiers: {}, },],
    };

    expect(
      () => harnessAdapterFactoryFor(acp,)("ghost", ["omp",],),
    ).toThrow('no harness profile named "ghost" — adapter factory cannot resolve its flavor',);
  });
});

describe("initHarnessRuntime", () => {
  it("composes once: repeated getters hand out the same instance", () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{ name: "p", command: ["fake", "p",], tiers: {}, sandboxRoot: process.cwd(), },],
    };

    initHarnessRuntime(acp,);

    const first = getHarnessRuntime();
    expect(first,).toBeDefined();
    expect(getHarnessRuntime(),).toBe(first,);
    expect(first?.acp,).toBe(acp,);
    expect(isHarnessRuntimeComposed(),).toBe(true,);

    // A later init replaces the composition (boot calls init exactly once).
    initHarnessRuntime(acp,);
    expect(getHarnessRuntime(),).not.toBe(first,);
    expect(isHarnessRuntimeComposed(),).toBe(true,);
  });

  it("a disabled config composes nothing", () => {
    initHarnessRuntime({ enabled: false, profiles: [], },);
    expect(getHarnessRuntime(),).toBeNull();
    expect(isHarnessRuntimeComposed(),).toBe(false,);
  });

  it("reset clears the composition state", () => {
    initHarnessRuntime({ enabled: true, profiles: [], },);
    expect(isHarnessRuntimeComposed(),).toBe(true,);
    resetHarnessRuntime();
    expect(isHarnessRuntimeComposed(),).toBe(false,);
  });
});

describe("runtime characteristic catalog wiring", () => {
  const acp: HarnessAcpConfig = {
    enabled: true,
    profiles: ["a", "b",].map((name,) => ({
      name,
      command: ["fake", name,],
      tiers: { fast: { model: `${name}/fast`, capabilities: ["tools",], }, },
      sandboxRoot: process.cwd(),
    })),
  };

  function favorableRow(): GradingCharacteristicRow {
    const end = new Date(Date.now() - 60_000,);
    return {
      provider: "fake",
      model: "b/fast",
      profile: "b",
      tier: "fast",
      task_type: "",
      surface: "",
      context_band: "",
      verdict: "good",
      confidence: 0.9,
      sample_count: 10,
      use_scenario_tags_json: "[]",
      pitfall_tags_json: "[]",
      evidence_refs_json: "[]",
      quality_score: null,
      error_rate: 0,
      latency_p50_ms: null,
      latency_p95_ms: null,
      cost_per_1k_observed: null,
      window_start: new Date(end.getTime() - 60_000,).toISOString(),
      window_end: end.toISOString(),
      last_graded_at: end.toISOString(),
      rubric_version: "v1",
      source: "test",
    };
  }

  function fakeForBoth() {
    return fakeFactory({
      a: { models: ["a/fast",], },
      b: { models: ["b/fast",], },
    },);
  }

  it("flag on applies the injected catalog rows after the hard gates", async () => {
    const { factory, } = fakeForBoth();
    initHarnessRuntime(acp, factory, {
      characteristics: [favorableRow(),],
      characteristicTieBreak: true,
    },);

    const picks = await getHarnessRuntime()?.selector.select({
      taskType: "chat",
      needsCapabilities: [],
    },);

    expect(picks?.map((pick,) => pick.profile),).toEqual(["b", "a",],);
  });

  it("flag off passes no catalog influence even when rows are supplied", async () => {
    const { factory, } = fakeForBoth();
    initHarnessRuntime(acp, factory, { characteristics: [favorableRow(),], },);

    const picks = await getHarnessRuntime()?.selector.select({
      taskType: "chat",
      needsCapabilities: [],
    },);

    expect(picks?.map((pick,) => pick.profile),).toEqual(["a", "b",],);
  });
});

describe("closeHarnessRuntime", () => {
  it("is a null-safe no-op when the runtime is uncomposed", () => {
    initHarnessRuntime({ enabled: false, profiles: [], },);
    expect(() => closeHarnessRuntime()).not.toThrow();
  });

  // The exact sync entry both server shutdown paths call (graceful
  // shutdown AND the `process.on("exit")` hard-exit guard, which cannot
  // await): probed children must die through it.
  it("closes the composed registry's spawned children", async () => {
    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{ name: "p", command: ["fake", "p",], tiers: {}, sandboxRoot: process.cwd(), },],
    };

    const { factory, logs, } = fakeFactory({ p: { models: [], }, },);

    initHarnessRuntime(acp, factory,);
    await getHarnessRuntime()?.registry.ensureProbed("p",);
    closeHarnessRuntime();

    expect(logs.get("p",)?.closes,).toBe(1,);
    expect(getHarnessRuntime()?.registry.connection("p",),).toBeUndefined();
  });
});

// Resource contract: in-memory fakes + the in-memory admin-settings store
// (reset in afterEach); the runtime singleton is reset by the file-level
// afterEach above. No DB, no subprocess, no ports — parallel-safe.
describe("initHarnessRuntime effective admin settings (BUG 369e695)", () => {
  it("a runtime composed from an enabled file config stops selecting when the store override flips off", async () => {
    const p: AcpProfileConfig = {
      name: "p",
      command: ["fake", "p",],
      tiers: { fast: { model: "p/fast", capabilities: ["tools",], }, },
      tosGrayzoneAcknowledged: true,
      sandboxRoot: process.cwd(),
    };

    initHarnessAdminSettings({ enabled: true, profiles: [p,], },);
    fakeFactory({ p: { models: ["p/fast",], }, },);
    initHarnessRuntime({ enabled: true, profiles: [p,], },);
    harnessAdminSettings.update({ enabled: false, },);

    const runtime = getHarnessRuntime();
    expect(runtime,).not.toBeNull();
    const picks = await runtime?.selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(picks,).toEqual([],);
  });
});

// Permission queue wiring (TASK-permission-approval-flow).
// Resource contract: in-memory fakes + the in-memory admin-settings store
// (reset by the file-level hooks above); the runtime singleton is likewise
// reset there. No DB, no subprocess, no ports — parallel-safe.
describe("runtime permission queue (TASK-permission-approval-flow)", () => {
  const profile: AcpProfileConfig = {
    name: "p",
    command: ["fake", "p",],
    tiers: { fast: { model: "p/fast", capabilities: ["tools",], }, },
    tosGrayzoneAcknowledged: true,
    sandboxRoot: process.cwd(),
  };

  it("composes the permission queue on the runtime", () => {
    const { factory, } = fakeFactory({},);
    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [profile,], }, factory, },);

    expect(runtime.permissions,).toBeInstanceOf(PermissionQueue,);
  });

  it("refuses an approval no advertised option can carry", async () => {
    const { factory, logs, } = fakeFactory({ p: { models: ["p/fast",], }, },);
    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [profile,], }, factory, },);
    await runtime.registry.ensureProbed("p",);

    const parked = await runtime.permissions.submit({
      profile: "p",
      pending: { params: { sessionId: "s", kind: "edit", }, kind: "edit", },
      sandboxRoot: process.cwd(),
    },);

    if (parked.decision !== "pending") { throw new Error("expected the edit ask to park",); }

    // The parked ask advertises no options, so the production adapter refuses
    // an allow it cannot carry — and the default fake mirrors that refusal.
    expect(runtime.permissions.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },),).toEqual({
      ok: false,
      code: "refused",
      message: 'the harness refused the decision - the tool call was refused (profile "p")',
    },);

    expect(logs.get("p",)?.permissions,).toEqual([{ outcome: "allow_once", },],);
  });

  it("the composed factory reports adapter asks into the queue and withdrawals out", async () => {
    let captured: HarnessAdapterCommandOptions | undefined;
    const { factory: base, } = fakeFactory({ p: { models: ["p/fast",], }, },);
    const factory: HarnessAdapterFactory = (name, command, options,) => {
      captured = options;
      return base(name, command,);
    };

    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [profile,], }, factory, },);
    await runtime.registry.ensureProbed("p",);

    expect(captured?.onPermissionRequest,).toBeTypeOf("function",);
    expect(captured?.onPermissionWithdrawn,).toBeTypeOf("function",);

    captured?.onPermissionRequest?.({ params: { sessionId: "s", kind: "edit", }, kind: "edit", },);
    await runtime.permissions.idle();
    expect(runtime.permissions.pendingCount(),).toBe(1,);

    captured?.onPermissionWithdrawn?.();
    expect(runtime.permissions.pendingCount(),).toBe(0,);
  });

  it("a disabled config composes no queue — the flow is inert", () => {
    initHarnessRuntime({ enabled: false, profiles: [], },);
    expect(getHarnessRuntime(),).toBeNull();
  });
});

describe("runtime thread scope (TASK-harness-per-thread-principal-and-secret-mount)", () => {
  const threadProfile: AcpProfileConfig = {
    name: "p",
    command: ["fake", "p",],
    tiers: { fast: { model: "p/fast", capabilities: ["tools",], }, },
    tosGrayzoneAcknowledged: true,
    sandboxRoot: process.cwd(),
    additionalDirectories: ["/admin/only",],
    mcpServers: [{ name: "admin-only", command: "admin-mcp", },],
    health: { maxConsecutiveFailures: 1, cooldownMs: 60_000, },
  };

  /** One fake adapter per factory call, each with its own call log. */
  function loggingFactory(spec: { failPrompt?: HarnessAcpError["kind"] } = {},) {
    const logs: FakeAdapterLog[] = [];
    const factory: HarnessAdapterFactory = () => {
      const made = fakeAdapter({ models: ["p/fast",], ...spec, },);
      logs.push(made.log,);
      return made.adapter;
    };

    return { factory, logs, };
  }

  it("answers a thread's ask on that thread's own adapter, never another's", async () => {
    const { factory, logs, } = loggingFactory();
    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [threadProfile,], }, factory, },);
    const scope = { threadId: "t-a", userId: "user-a", root: process.cwd(), env: {}, };
    await runtime.factory("p", ["fake", "p",], { cwd: scope.root, thread: scope, },);
    await runtime.factory("p", ["fake", "p",], {
      cwd: scope.root,
      thread: { ...scope, threadId: "t-b", userId: "user-b", },
    },);

    const parked = await runtime.permissions.submit({
      profile: "p",
      threadId: "t-a",
      pending: { params: { sessionId: "s", kind: "edit", }, kind: "edit", },
      sandboxRoot: process.cwd(),
    },);

    if (parked.decision !== "pending") { throw new Error("expected the edit ask to park",); }

    runtime.permissions.resolve({ id: parked.id, decision: "deny", decider: ADMIN, },);

    // The decision reached thread A's child only; thread B's child saw nothing.
    expect(logs[0]?.permissions,).toEqual([{ outcome: "reject_once", },],);
    expect(logs[1]?.permissions,).toEqual([],);
  });

  it("unregisters a thread adapter when its turn closes it", async () => {
    const { factory, logs, } = loggingFactory();
    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [threadProfile,], }, factory, },);
    const scope = { threadId: "t-a", userId: "user-a", root: process.cwd(), env: {}, };
    const adapter = await runtime.factory("p", ["fake", "p",], { cwd: scope.root, thread: scope, },);
    adapter.close();

    // A closed child can never answer: the ask parks instead of auto-allowing.
    const result = await runtime.permissions.submit({
      profile: "p",
      threadId: "t-a",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: process.cwd(),
    },);

    expect(result.decision,).toBe("pending",);
    expect(logs[0]?.permissions,).toEqual([],);
  });

  it("hands a thread child no admin additionalDirectories and the thread dir as cwd", async () => {
    const captured: HarnessAdapterCommandOptions[] = [];
    const { factory: base, } = fakeFactory({ p: { models: ["p/fast",], }, },);
    const factory: HarnessAdapterFactory = (name, command, options,) => {
      if (options) { captured.push(options,); }
      return base(name, command,);
    };

    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [threadProfile,], }, factory, },);
    const root = "/thread/dir";
    const threadServer = { name: "thread-only", command: "thread-mcp", };
    await runtime.factory("p", ["fake", "p",], {
      cwd: root,
      thread: { threadId: "t-a", userId: "user-a", root, env: {}, },
      mcpServers: [threadServer,],
    },);

    await runtime.factory("p", ["fake", "p",],);

    expect(captured[0]?.additionalDirectories,).toBeUndefined();
    expect(captured[0]?.cwd,).toBe(root,);
    // A thread gets ONLY its thread-scoped servers; the profile's are admin-only.
    expect(captured[0]?.mcpServers,).toEqual([threadServer,],);
    // The shared/admin connection keeps the profile's configured roots and servers.
    expect(captured[1]?.additionalDirectories,).toEqual(["/admin/only",],);
    expect(captured[1]?.mcpServers,).toEqual([{ name: "admin-only", command: "admin-mcp", },],);
  });

  it("a thread's failures open the thread's breaker, never the profile's", async () => {
    const { factory, } = loggingFactory({ failPrompt: "prompt", },);
    const runtime = createHarnessRuntime({ acp: { enabled: true, profiles: [threadProfile,], }, factory, },);
    const scope = { threadId: "t-a", userId: "user-a", root: process.cwd(), env: {}, };

    await runtime.selector.runTurn(
      { taskType: "chat", needsCapabilities: ["tools",], },
      "hi",
      runtime.factory,
      { connection: "thread", scope, },
    ).catch(() => undefined);

    expect(runtime.breaker.allow("p",),).toBe(true,);
    expect(runtime.breaker.allow("p", "t-a",),).toBe(false,);
  });
});

describe("refreshHarnessGradingScores", () => {
  it("is a no-op when runtime is uncomposed", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      resetHarnessRuntime();
      await refreshHarnessGradingScores(db,);
    } finally {
      sqlite.close();
    }
  });

  it("loads grading board scores into the live selector", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "local",
        subjectKey: "local-a|qwen3-8b",
        metric: "reaction_rate",
        value: 0.42,
        unit: "rate",
        basis: "measured",
        source: "loop-lore",
        observedAt: "2026-12-05T00:00:00.000Z",
        meta: { messages: 40, reacted_messages: 12, published: true, sample_floor: 30, },
      },);

      const { factory, } = fakeFactory({ p: { models: [], reply: "ok", }, },);
      initHarnessRuntime(
        { enabled: true, profiles: [{ name: "p", command: ["fake", "p",], tiers: {}, sandboxRoot: process.cwd(), },], },
        factory,
      );

      await refreshHarnessGradingScores(db,);

      const scores = (getHarnessRuntime()!.selector as unknown as { quality: Map<string, number> }).quality;
      expect(scores.get("qwen3-8b",),).toBeCloseTo(0.42, 8,);
    } finally {
      resetHarnessRuntime();
      sqlite.close();
    }
  });
});
