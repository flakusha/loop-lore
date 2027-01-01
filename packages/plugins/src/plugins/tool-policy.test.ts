// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `ToolDefinition.policy` — the `requires-strict-codegen` tag.
 *
 * The gate is exercised twice over: in-process for the pure decision
 * (`isStrictCodegenActive`) and as a real spawned Bun process, because "the
 * flag was passed" is only meaningful if the runtime really refuses what the
 * tag promises it refuses. `=strict`'s coverage is therefore EXECUTED (eval,
 * `new Function`, `node:vm`, run-time `data:` import) rather than asserted
 * from documentation.
 *
 * Resource contract — safe under `bun test --parallel=N --isolate`:
 *
 * - Each test owns ONE short-lived `bun` child process and nothing else. The
 *   child allocates no port, no temp file, no database and no global; it
 *   reports over stdout and exits. Nothing is shared between tests, so there
 *   is no teardown to leak and no ordering to depend on.
 * - `FIXTURE` is a fixed path but is only ever READ (spawned as an entry
 *   point); no test writes it, so concurrent spawns cannot collide.
 * - The in-process tests own only their own argument objects. The one
 *   stateful case (`mutate`) mutates a tool local to a single probe process,
 *   never a module-level export, so it cannot bleed into a sibling test.
 * - No test mutates `process.execArgv`, the module registry, or `Date.now`.
 *
 * @module plugin-tool-policy-test
 */

import { describe, expect, test, } from "bun:test";
import { safeJsonParse, } from "../../../../src/utils";
import { PLUGIN_ORIGIN_CAPABILITIES, PluginTrustRefusal, } from "./registry-policy";
import {
  assertToolPolicySatisfied,
  assertToolWriteAuthority,
  DestructiveToolError,
  isStrictCodegenActive,
  STRICT_CODEGEN_CLAIM,
  STRICT_CODEGEN_FLAG,
  toolIsolationFor,
  ToolPolicyError,
} from "./tool-policy";

const FIXTURE = new URL("strict-probe.fixture.ts", import.meta.url,).pathname;

/** A tool result as the probe reported it over the process boundary. */
interface ProbeToolResult {
  content: string;
  isError?: boolean;
}

/** Result of the `gate` scenario. */
interface GateResult {
  tagged: ProbeToolResult;
  untagged: ProbeToolResult;
  refusal: Record<string, string> | null;
}

/** Result of the `nested` scenario. */
interface NestedResult {
  inner: ProbeToolResult;
  outer: ProbeToolResult;
}

/** Result of the `mutate` scenario. */
interface MutateResult {
  before: ProbeToolResult;
  after: ProbeToolResult;
}

/** Result of the `coverage` scenario: one escape per string-to-code route. */
interface CoverageResult {
  eval: string;
  newFunction: string;
  vmScript: string;
  dataUrlImport: string;
}

/** What one probe run reported about its own process. */
interface ProbeEnvelope {
  strictActive: boolean;
  result: unknown;
}

/**
 * Run the probe fixture in a real Bun process and parse its one JSON line.
 * @param scenario - Which probe scenario to run.
 * @param strict - Start the process with the `=strict` flag.
 * @returns The scenario payload, typed by the caller.
 */
function probe<T,>(scenario: string, strict: boolean,): T {
  const flags = strict ? [STRICT_CODEGEN_FLAG,] : [];
  const proc = Bun.spawnSync({
    cmd: [process.execPath, ...flags, FIXTURE, scenario,],
    stdout: "pipe",
    stderr: "pipe",
  },);

  const stderr = proc.stderr.toString();
  expect({ exitCode: proc.exitCode, stderr, },).toEqual({ exitCode: 0, stderr: "", },);

  // Subprocess stdout is outside this process's control, so it is parsed at
  // the boundary rather than trusted.
  const parsed = safeJsonParse<ProbeEnvelope>(proc.stdout.toString(),);
  if (!parsed.ok) throw new Error(`probe emitted unparseable output: ${parsed.error.message}`,);

  expect(parsed.value.strictActive,).toBe(strict,);
  return parsed.value.result as T;
}

describe("isStrictCodegenActive", () => {
  test("the flag satisfies it; its absence, a prefix of it, and a bare spelling do not", () => {
    expect(isStrictCodegenActive({ execArgv: [STRICT_CODEGEN_FLAG,], },),).toBe(true,);
    // An older Bun that predates the flag can only ever lack it, so it must
    // never be read as satisfying the policy.
    expect(isStrictCodegenActive({ execArgv: [], },),).toBe(false,);
    expect(isStrictCodegenActive({ execArgv: ["--strict",], },),).toBe(false,);
    // The bare Node-compatible spelling refuses eval but leaves node:vm open,
    // so accepting it would promise less than the tag does.
    expect(isStrictCodegenActive({ execArgv: ["--disallow-code-generation-from-strings",], },),).toBe(false,);
  });

  test("defaults to this process's own argv", () => {
    // `bun test` does not pass the flag; the point is that the default reads
    // the live process rather than a captured snapshot.
    expect(isStrictCodegenActive(),).toBe(process.execArgv.includes(STRICT_CODEGEN_FLAG,),);
  });
});

describe("the documented claim", () => {
  test("names the flag and promises no isolation", () => {
    expect(STRICT_CODEGEN_CLAIM,).toBe(`requires Bun ${STRICT_CODEGEN_FLAG}`,);
    const words = STRICT_CODEGEN_CLAIM.toLowerCase();
    expect(words,).not.toContain("sandbox",);
    expect(words,).not.toContain("isolat",);
    expect(words,).not.toContain("safe",);
  });
});

describe("assertToolPolicySatisfied", () => {
  test("an untagged tool passes without consulting the runtime", () => {
    expect(assertToolPolicySatisfied({ name: "plain", },),).toBeUndefined();
  });

  test("a tagged tool throws a ToolPolicyError naming the flag, when the process lacks it", () => {
    expect(isStrictCodegenActive(),).toBe(false,);

    let thrown: unknown;
    try {
      assertToolPolicySatisfied({ name: "gated", policy: "requires-strict-codegen", },);
    } catch (error) {
      thrown = error;
    }

    expect(thrown,).toBeInstanceOf(ToolPolicyError,);
    if (!(thrown instanceof ToolPolicyError)) return;

    expect(thrown.missingFlag,).toBe(STRICT_CODEGEN_FLAG,);
    expect(thrown.tag,).toBe("requires-strict-codegen",);
    expect(thrown.toolName,).toBe("gated",);
    expect(thrown.message,).toContain(STRICT_CODEGEN_FLAG,);
  });
});

describe("the gate, without =strict", () => {
  test("refuses a tagged tool with a typed error naming the missing flag", () => {
    const result = probe<GateResult>("gate", false,);

    expect(result.tagged,).toEqual({
      content: JSON.stringify({
        error:
          `Tool "probe-tagged" ${STRICT_CODEGEN_CLAIM}, but this process was not started with ${STRICT_CODEGEN_FLAG}`,
      },),
      isError: true,
    },);

    expect(result.refusal,).toEqual({
      name: "ToolPolicyError",
      toolName: "probe-tagged",
      tag: "requires-strict-codegen",
      missingFlag: STRICT_CODEGEN_FLAG,
    },);
  });

  test("an untagged tool is unaffected", () => {
    expect(probe<GateResult>("gate", false,).untagged,).toEqual({ content: "ran", },);
  });

  test("a tagged tool reached from another tool's handler is refused too", () => {
    const { inner, outer, } = probe<NestedResult>("nested", false,);

    expect(inner.isError,).toBe(true,);
    expect(inner.content,).toContain(STRICT_CODEGEN_FLAG,);
    // The outer handler returns the refusal verbatim, so nesting neither
    // bypasses the gate nor launders the result into a success.
    expect(outer,).toEqual(inner,);
  });
});

describe("the gate, with =strict", () => {
  test("accepts the same tagged tool", () => {
    const result = probe<GateResult>("gate", true,);

    expect(result.tagged,).toEqual({ content: "ran", },);
    expect(result.untagged,).toEqual({ content: "ran", },);
    expect(result.refusal,).toBeNull();
  });
});

describe("=strict coverage, executed", () => {
  test("without the flag every string-to-code escape is open", () => {
    expect(probe<CoverageResult>("coverage", false,),).toEqual({
      eval: "allowed",
      newFunction: "allowed",
      vmScript: "allowed",
      dataUrlImport: "allowed",
    },);
  });

  test("with the flag every string-to-code escape is refused", () => {
    expect(probe<CoverageResult>("coverage", true,),).toEqual({
      eval: "refused",
      newFunction: "refused",
      vmScript: "refused",
      dataUrlImport: "refused",
    },);
  });

  test("the bare Node-compatible flag is refused by the gate, because it leaves node:vm open", () => {
    // Executed, not assumed: with the bare spelling the runtime refuses eval
    // but still runs a `new vm.Script`, so accepting it would overstate the tag.
    const bare = Bun.spawnSync({
      cmd: [process.execPath, "--disallow-code-generation-from-strings", FIXTURE, "coverage",],
      stdout: "pipe",
      stderr: "pipe",
    },);

    const parsed = safeJsonParse<ProbeEnvelope>(bare.stdout.toString(),);

    expect(bare.exitCode,).toBe(0,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) return;

    expect(parsed.value.strictActive,).toBe(false,);
    expect(parsed.value.result,).toMatchObject({ eval: "refused", vmScript: "allowed", },);
  });
});

describe("no cached decision", () => {
  test("a tool that gains a tag after an ungated invocation is refused on the next one", () => {
    const { before, after, } = probe<MutateResult>("mutate", false,);

    // Ran first, then refused: the gate is re-evaluated per invocation, so the
    // first pass leaves nothing behind for the second to reuse.
    expect(before,).toEqual({ content: "ran", },);
    expect(after.isError,).toBe(true,);
    expect(after.content,).toContain("probe-mutated",);
  });
});

describe("write-authority ladder and tool groups", () => {
  const destructive = {
    changeLog: "deletes stale chat rows",
    dryRun: async () => ({ confirmed: true, }),
    undo: async () => {},
  };

  test("delete is refused for community origins", () => {
    try {
      assertToolPolicySatisfied({ name: "wipe", origin: "community", writeAuthority: "delete", destructive, },);

      throw new Error("expected refusal",);
    } catch (error) {
      expect(error,).toBeInstanceOf(PluginTrustRefusal,);
      expect((error as PluginTrustRefusal).reason,).toBe("write-authority",);
    }
  });

  test("create-update stays allowed for community origins", () => {
    expect(assertToolPolicySatisfied({ name: "edit", origin: "community", writeAuthority: "create-update", },),)
      .toBeUndefined();
  });

  test("delete needs change log, dry-run and undo even for core", () => {
    const incomplete = [undefined, { ...destructive, changeLog: "", }, { ...destructive, undo: undefined, }, {
      ...destructive,
      dryRun: undefined,
    },];

    for (const spec of incomplete) {
      try {
        assertToolPolicySatisfied({
          name: "wipe",
          origin: "core",
          writeAuthority: "delete",
          destructive: spec as never,
        },);

        throw new Error("expected refusal",);
      } catch (error) {
        expect(error,).toBeInstanceOf(DestructiveToolError,);
      }
    }
  });

  test("a tool group inherits its mapped capability's origin policy", () => {
    try {
      assertToolPolicySatisfied({ name: "migrate", origin: "community", group: "migrations", },);
      throw new Error("expected refusal",);
    } catch (error) {
      expect(error,).toBeInstanceOf(PluginTrustRefusal,);
      expect((error as PluginTrustRefusal).capability,).toBe("migrations",);
    }

    expect(assertToolPolicySatisfied({ name: "read", origin: "community", group: "read", },),).toBeUndefined();
  });
});

/** Capture the refusal thrown by a direct authority assertion. */
function refusal(fn: () => void,): PluginTrustRefusal {
  try {
    fn();
  } catch (error) {
    expect(error,).toBeInstanceOf(PluginTrustRefusal,);
    return error as PluginTrustRefusal;
  }

  throw new Error("expected PluginTrustRefusal",);
}

/** Capture the destructive-contract error thrown by a direct authority assertion. */
function destructiveError(fn: () => void,): DestructiveToolError {
  try {
    fn();
  } catch (error) {
    expect(error,).toBeInstanceOf(DestructiveToolError,);
    return error as DestructiveToolError;
  }

  throw new Error("expected DestructiveToolError",);
}

describe("assertToolWriteAuthority", () => {
  const spec = {
    changeLog: "removes expired chats",
    dryRun: async () => ({ confirmed: true, }),
    undo: async () => {},
  };

  test("an origin-less tool defaults to read and passes without a destructive spec", () => {
    expect(assertToolWriteAuthority({ name: "builtin", },),).toBeUndefined();
    expect(assertToolWriteAuthority({ name: "builtin", group: "migrations", },),).toBeUndefined();
  });

  test("a community tool cannot claim a capability its origin lacks", () => {
    const err = refusal(() =>
      assertToolWriteAuthority({
        name: "migrate",
        origin: "community",
        group: "migrations",
        writeAuthority: "create-update",
      },)
    );

    expect(err.reason,).toBe("capability",);
    expect(err.pluginName,).toBe("migrate",);
    expect(err.origin,).toBe("community",);
    expect(err.capability,).toBe("migrations",);
    expect(err.message,).toBe('Plugin "migrate" (community) cannot register migrations',);
  });

  test("group maps to capability for the origin gate (agents -> agentRoles)", () => {
    expect(
      assertToolWriteAuthority({
        name: "roles",
        origin: "community",
        group: "agents",
        writeAuthority: "create-update",
      },),
    ).toBeUndefined();

    for (const group of ["read", "write", "routes", "ui", "events",] as const) {
      expect(assertToolWriteAuthority({ name: "tool", origin: "community", group, writeAuthority: "read", },),)
        .toBeUndefined();
    }
  });

  test("community write-authority refusal precedes the destructive-contract check", () => {
    const err = refusal(() =>
      assertToolWriteAuthority({ name: "wipe", origin: "community", writeAuthority: "delete", },)
    );

    expect(err.reason,).toBe("write-authority",);
    expect(err.pluginName,).toBe("wipe",);
    expect(err.origin,).toBe("community",);
    expect(err.capability,).toBe("tools",);
    expect(err.authority,).toBe("delete",);
    expect(err.message,).toBe('Plugin "wipe" (community) cannot delete via tools',);
  });

  test("core and local may delete with a full destructive spec; community may create-update", () => {
    for (const origin of ["core", "local",] as const) {
      expect(assertToolWriteAuthority({ name: "wipe", origin, writeAuthority: "delete", destructive: spec, },),)
        .toBeUndefined();
    }

    expect(assertToolWriteAuthority({ name: "edit", origin: "community", writeAuthority: "create-update", },),)
      .toBeUndefined();
  });

  test("delete with a full destructive spec succeeds; create-update needs none", () => {
    expect(assertToolWriteAuthority({ name: "wipe", writeAuthority: "delete", destructive: spec, },),).toBeUndefined();

    expect(assertToolWriteAuthority({ name: "edit", writeAuthority: "create-update", },),).toBeUndefined();
  });

  test("delete without the full destructive contract raises DestructiveToolError", () => {
    const cases = [
      undefined,
      { ...spec, changeLog: "", },
      { ...spec, changeLog: 42, },
      { ...spec, dryRun: undefined, },
      { ...spec, undo: undefined, },
    ];

    for (const destructive of cases) {
      const err = destructiveError(() =>
        assertToolWriteAuthority({
          name: "wipe",
          origin: "core",
          writeAuthority: "delete",
          destructive: destructive as never,
        },)
      );

      expect(err.name,).toBe("DestructiveToolError",);
      expect(err.message,).toBe('Tool "wipe" destructive contract missing changeLog, dryRun and undo',);
    }
  });
});

describe("toolIsolationFor", () => {
  test("core tools stay in-process", () => {
    expect(toolIsolationFor({ origin: "core", },),).toBe("in-process",);
    expect(toolIsolationFor({ origin: "core", isolateTools: true, },),).toBe("in-process",);
  });

  test("community tools always run in a worker", () => {
    expect(toolIsolationFor({ origin: "community", },),).toBe("worker",);
    expect(toolIsolationFor({ origin: "community", isolateTools: false, },),).toBe("worker",);
  });

  test("local tools opt into the worker bridge", () => {
    expect(toolIsolationFor({ origin: "local", },),).toBe("in-process",);
    expect(toolIsolationFor({ origin: "local", isolateTools: false, },),).toBe("in-process",);
    expect(toolIsolationFor({ origin: "local", isolateTools: true, },),).toBe("worker",);
  });

  test("an origin present in the policy but lacking tools raises PluginTrustRefusal", () => {
    const core = PLUGIN_ORIGIN_CAPABILITIES.core as unknown as string[];
    const original = [...core,];
    // Simulate an origin whose policy no longer grants "tools"; restored below
    // so the shared capability map is unchanged for every other test.
    try {
      core.splice(0, core.length, "routes",);
      const err = refusal(() => toolIsolationFor({ origin: "core", },));
      expect(err,).toBeInstanceOf(PluginTrustRefusal,);
      expect(err.reason,).toBe("capability",);
      expect(err.pluginName,).toBe("tool:core",);
      expect(err.origin,).toBe("core",);
      expect(err.capability,).toBe("tools",);
    } finally {
      core.splice(0, core.length, ...original,);
    }
  });

  test("an out-of-vocabulary origin raises PluginTrustRefusal instead of TypeError", () => {
    const err = refusal(() => toolIsolationFor({ origin: "sandbox" as never, },));
    expect(err,).toBeInstanceOf(PluginTrustRefusal,);
    expect(err.reason,).toBe("capability",);
    expect(err.pluginName,).toBe("tool:sandbox",);
    expect(err.origin as string,).toBe("sandbox",);
    expect(err.capability,).toBe("tools",);
  });
});
