// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tool requirements and execution-boundary policy.
 *
 * Core tools keep the in-process path. Community tools always run behind the
 * worker bridge (`./worker-host`), as do local tools whose manifest opts in;
 * the bridge carries only explicitly allowlisted identity fields.
 *
 * The `requires-strict-codegen` tag is a process requirement, NOT isolation:
 * it checks the process was started with the Bun flag
 * `--disallow-code-generation-from-strings=strict`, which refuses the
 * string-to-code escape (`eval`, `new Function`, `node:vm`, runtime `data:`
 * imports) for the whole process, Workers included.
 *
 * The check runs on every invocation and is never cached, so a tool registered
 * before its tag was known is still gated, and a tool that gains a tag after a
 * first invocation cannot keep that first decision.
 *
 * @module plugin-tool-policy
 */

import { PLUGIN_ORIGIN_CAPABILITIES, PluginTrustRefusal, } from "./registry-policy";
import type { PluginOrigin, } from "./types";

/** Bun flag that turns off string-to-code for the whole process. */
export const STRICT_CODEGEN_FLAG = "--disallow-code-generation-from-strings=strict";

/**
 * The claim a `requires-strict-codegen` tag makes, verbatim. Pinned by test:
 * it names the flag and promises nothing about isolation.
 */
export const STRICT_CODEGEN_CLAIM = `requires Bun ${STRICT_CODEGEN_FLAG}`;

/** Requirements a plugin tool may declare. Adding one is a security change. */
export type ToolPolicyTag = "requires-strict-codegen";

/** Inputs for {@link isStrictCodegenActive}. */
export interface StrictCodegenOptions {
  /** Defaults to this process's own argv. A test seam: an argv from another runtime. */
  execArgv?: readonly string[];
}

/**
 * Whether this process refuses string-to-code, per `process.execArgv`.
 *
 * Bun reads the flag at startup and no API lowers it afterwards, so the argv
 * is the whole of the observable state. A runtime that does not know the flag
 * can never list it, and is therefore never treated as satisfying it.
 * @param options - see {@link StrictCodegenOptions}
 * @returns True only when the exact `=strict` spelling is present.
 */
export function isStrictCodegenActive(options: StrictCodegenOptions = {},): boolean {
  const argv = options.execArgv ?? process.execArgv;
  return argv.includes(STRICT_CODEGEN_FLAG);
}

/**
 * A tool declared a policy tag this process does not satisfy. Carries the tag
 * and the flag that would satisfy it, so the refusal names what is missing
 * instead of asserting an isolation boundary that does not exist.
 */
export class ToolPolicyError extends Error {
  /** The tool that was refused. */
  readonly toolName: string;
  /** The tag the tool declared. */
  readonly tag: ToolPolicyTag;
  /** The flag whose absence caused the refusal. */
  readonly missingFlag: string;

  /**
   * @param toolName - Refused tool's name.
   * @param tag - Tag the tool declared.
   */
  constructor(toolName: string, tag: ToolPolicyTag,) {
    super(`Tool "${toolName}" ${STRICT_CODEGEN_CLAIM}, but this process was not started with ${STRICT_CODEGEN_FLAG}`);
    this.name = "ToolPolicyError";
    this.toolName = toolName;
    this.tag = tag;
    this.missingFlag = STRICT_CODEGEN_FLAG;
  }
}

/** Inputs for {@link assertToolPolicySatisfied}. */
export interface ToolPolicySubject {
  name: string;
  policy?: ToolPolicyTag;
}

/**
 * Gate one invocation. Called at invocation time by `executePluginTool`.
 * @param tool - The tool about to run.
 * @throws {ToolPolicyError} When a declared tag is unsatisfied by this process.
 */
export function assertToolPolicySatisfied(tool: ToolPolicySubject,): void {
  if (tool.policy === "requires-strict-codegen" && !isStrictCodegenActive()) {
    throw new ToolPolicyError(tool.name, tool.policy,);
  }
}

/** Where a tool handler runs. */
export type ToolIsolation = "in-process" | "worker";

/** Capability fields explicitly allowed across the worker bridge. */
export const TOOL_BRIDGE_CAPABILITIES = ["actorId", "chatId",] as const;

/** Origin tags consulted at invocation time. */
export interface ToolIsolationSubject {
  readonly origin: PluginOrigin;
  readonly isolateTools?: boolean;
}

/**
 * Resolve a tool boundary from the registry origin trust tiers.
 * @param subject - origin recorded at registration and its manifest opt-in
 * @returns "worker" for community and opt-in local, else "in-process"
 * @throws {PluginTrustRefusal} When the origin may not register tools at all
 */
export function toolIsolationFor(subject: ToolIsolationSubject,): ToolIsolation {
  if (!PLUGIN_ORIGIN_CAPABILITIES[subject.origin].includes("tools",)) {
    throw new PluginTrustRefusal({
      reason: "capability",
      pluginName: "tool:" + subject.origin,
      origin: subject.origin,
      capability: "tools",
    },);
  }
  return subject.origin === "community" || (subject.origin === "local" && subject.isolateTools === true)
    ? "worker"
    : "in-process";
}
