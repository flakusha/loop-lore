// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Acceptance probe: stubbed-ComfyUI validation of a derived workflow row.
 *
 * Given a `DeriveResult` plus its converted graph and the pinned snapshot,
 * the probe injects the `{{placeholders}}`, substitutes the smallest
 * parameter set that exercises every binding (each parameter's own
 * default) offline through `substituteWorkflow`, and reports binding
 * coverage: every derived parameter bound, every placeholder resolvable.
 * One boundary pin may fan out to several inner inputs, so a parameter
 * bound more than once is reported, not failed.
 *
 * Offline throughout — the snapshot is a committed fixture; no server, no
 * weights. Server-side submission is out of scope (deferred per ticket).
 *
 * Parallel-safe by construction: the probe is a pure function of its
 * options — no listening socket (no server at all, stubbed or otherwise),
 * no filesystem writes, no shared mutable state. Concurrent runs share only
 * the committed snapshot fixture, read-only. Each call allocates its own
 * bindings and substitution vars, so there is nothing to tear down and no
 * `afterEach`/`finally` to forget; a failed probe leaks nothing.
 *
 * @module comfyui-params/probe
 */
import { type Brand, brand, } from "../../utils/brands";
import { dynamicComboOptions, lookupClass, } from "../comfyui-converter/object-info";
import type { ApiGraph, ObjectInfoClass, ObjectInfoSnapshot, } from "../comfyui-converter/types";
import { findUnresolvedPlaceholders, substituteWorkflow, type SubstitutionVars, } from "../workflow-substitutor";
import { ParameterDerivationError, } from "./errors";
import { type InjectedPlaceholder, injectPlaceholders, } from "./inject";
import { specOf, specTagOf, staticOptions, } from "./spec-shape";
import type { DeriveResult, } from "./types";

/** Probe-run identity: the workflow row under test. */
export type ProbeWorkflowId = Brand<string, "ProbeWorkflowId">;

/** Options for {@link runAcceptanceProbe}. */
export interface ProbeOptions {
  readonly workflowId: string;
  readonly graph: ApiGraph;
  readonly derived: DeriveResult;
  readonly snapshot: ObjectInfoSnapshot;
  readonly expectedOutputKind: string;
}

/** A parameter bound to more than one input (boundary-pin fan-out). */
export interface ProbeFanOut {
  readonly name: string;
  readonly bindings: number;
}

/** Outcome of {@link runAcceptanceProbe}. */
export interface ProbeResult {
  readonly workflowId: ProbeWorkflowId;
  readonly ok: boolean;
  readonly parameters: number;
  readonly bindings: number;
  readonly fanOut: readonly ProbeFanOut[];
  readonly errors: readonly string[];
}

/** Node classes that emit the expected output kind, by class-name match. */
const KIND_MATCHERS: Readonly<Record<string, RegExp>> = {
  image: /saveimage|previewimage|imagesaver/i,
  video: /savevideo|videocombine|continuitypublish|dasiwah3clipassemble/i,
  audio: /saveaudio/i,
};

/**
 * Flatten the override map back into placeholder bindings for injection.
 * @param derived - Derived parameters plus the `{{var}}` override map
 * @returns Bindings ready for {@link injectPlaceholders}
 */
function bindingsOf(derived: DeriveResult,): InjectedPlaceholder[] {
  const bindings: InjectedPlaceholder[] = [];
  for (const [nodeId, fields,] of derived.overrides) {
    for (const [inputName, token,] of Object.entries(fields,)) {
      bindings.push({ nodeId, inputName, parameterName: token.slice(2, -2,), },);
    }
  }

  return bindings;
}

/**
 * Spec of a possibly dotted (`controller.branch_input`) graph input.
 * Walks dynamic-combo branches keyed by the graph\u0027s own controller
 * values (recursively, for nested chains); any unknown controller value
 * or malformed branch spec resolves to undefined — the sweep skips
 * rather than guesses (fail-closed elsewhere at conversion).
 * @param info - Snapshot class info
 * @param inputs - The node\u0027s graph inputs (controller values live here)
 * @param dotted - Graph input name, possibly dotted
 * @returns The resolved spec, or undefined when unresolvable
 */
function dottedSpecOf(
  info: ObjectInfoClass,
  inputs: Readonly<Record<string, unknown>>,
  dotted: string,
): readonly unknown[] | undefined {
  const parts = dotted.split(".",);
  let spec: unknown = specOf(info, parts[0] as string,);
  let prefix = parts[0] as string;
  for (let index = 1; index < parts.length; index += 1) {
    const branches = dynamicComboOptions(spec,);
    if (branches === undefined) { return undefined; }
    const branch = branches.find((candidate,) => candidate.key === inputs[prefix]);
    if (branch === undefined) { return undefined; }
    const part = parts[index] as string;
    const found = branch.inputs.find((candidate,) => candidate.name === part);
    if (found === undefined) { return undefined; }
    spec = found.spec;
    prefix = `${prefix}.${part}`;
  }

  return Array.isArray(spec,) ? spec as readonly unknown[] : undefined;
}

/**
 * Empty-COMBO and select-membership failures for combo inputs.
 *
 * Empty fires for every COMBO widget input present in the graph whose
 * snapshot option list is `[]` — bound or not: a literal widget value or a
 * `{{placeholder}}` cannot fix a class with no installed models behind it.
 * Membership (`combo-not-in-options`) stays bound+select-only and compares
 * the parameter default, never a template. A bare `["COMBO"]` tag
 * (`staticOptions` null) means options unknown, not empty, and never fires.
 * Each `node.input` is reported once (bound errors win over the sweep).
 * @param options - Graph, snapshot, bindings, and parameters under test
 * @returns Classified failure strings naming node.input and class
 */
export function comboErrors(options: {
  readonly graph: ApiGraph;
  readonly snapshot: ObjectInfoSnapshot;
  readonly bindings: readonly InjectedPlaceholder[];
  readonly parameters: DeriveResult["parameters"];
},): string[] {
  const errors: string[] = [];
  const reported = new Set<string>();
  const paramByName = new Map(options.parameters.map((parameter,) => [parameter.name, parameter,]),);
  for (const binding of options.bindings) {
    const node = options.graph[binding.nodeId];
    if (node === undefined) { continue; }
    const spec = specOf(lookupClass(options.snapshot, node.class_type,), binding.inputName,);
    if (specTagOf(spec,) !== "COMBO") { continue; }
    const combo = staticOptions(spec,);
    if (combo === null) { continue; }
    const key = `${binding.nodeId}.${binding.inputName}`;
    if (combo.length === 0) {
      reported.add(key,);
      errors.push(`empty-combo: ${key} (${node.class_type})`,);
      continue;
    }

    const parameter = paramByName.get(binding.parameterName,);
    if (parameter?.type === "select" && !combo.some((option,) => option.label === String(parameter.default,))) {
      reported.add(key,);
      errors.push(
        `combo-not-in-options: ${key} (${node.class_type}) "${String(parameter.default,)}"`,
      );
    }
  }

  // L1 widening: unbound COMBO widgets with an empty option list fail the
  // same way — the server would 400 on the literal value at submit time.
  // Link `[node, slot]` values are sockets, not widget values, so they skip.
  // Dotted dynamic-branch inputs resolve via `dottedSpecOf` (L3).
  for (const [nodeId, node,] of Object.entries(options.graph,)) {
    const info = lookupClass(options.snapshot, node.class_type,);
    if (info === undefined) { continue; }
    for (const [inputName, value,] of Object.entries(node.inputs,)) {
      const key = `${nodeId}.${inputName}`;
      if (reported.has(key,) || Array.isArray(value,)) { continue; }
      const spec = dottedSpecOf(info, node.inputs, inputName,);
      if (specTagOf(spec,) !== "COMBO") { continue; }
      const combo = staticOptions(spec,);
      if (combo === null || combo.length > 0) { continue; }
      reported.add(key,);
      errors.push(`empty-combo: ${key} (${node.class_type})`,);
    }
  }

  return errors;
}

/**
 * Run the stubbed acceptance probe for a derived workflow row.
 * @param options - Row id, converted graph, derived params, snapshot, output kind
 * @throws {ParameterDerivationError} When a derived parameter has no binding
 * @returns Coverage report; `ok` is false on any checkable defect
 */
export function runAcceptanceProbe(options: ProbeOptions,): ProbeResult {
  const { workflowId, graph, derived, snapshot, expectedOutputKind, } = options;
  const errors: string[] = [];
  const fanOut: ProbeFanOut[] = [];
  const bindings = bindingsOf(derived,);

  const counts = new Map<string, number>();
  for (const binding of bindings) {
    counts.set(binding.parameterName, (counts.get(binding.parameterName,) ?? 0) + 1,);
  }

  for (const parameter of derived.parameters) {
    const covered = counts.get(parameter.name,) ?? 0;
    if (covered === 0) {
      throw new ParameterDerivationError({ kind: "unknown-override-target", target: parameter.name, },);
    }

    if (covered > 1) {
      fanOut.push({ name: parameter.name, bindings: covered, },);
    }
  }

  const names = new Set(derived.parameters.map((parameter,) => parameter.name),);
  const orphaned = [...counts.keys(),].filter((name,) => !names.has(name,));
  if (orphaned.length > 0) {
    errors.push(`bindings without a parameter: ${orphaned.toSorted().join(", ",)}`,);
  }

  const classes = new Set(Object.values(graph,).map((node,) => node.class_type),);
  const missing = [...classes,].filter((className,) => !Object.hasOwn(snapshot, className,));
  if (missing.length > 0) {
    errors.push(`missing node classes: ${missing.toSorted().join(", ",)}`,);
  }

  const dangling: string[] = [];
  for (const [id, node,] of Object.entries(graph,)) {
    for (const [input, value,] of Object.entries(node.inputs,)) {
      if (Array.isArray(value,) && typeof value[0] === "string" && !Object.hasOwn(graph, value[0],)) {
        dangling.push(`${id}.${input}`,);
      }
    }
  }

  if (dangling.length > 0) {
    errors.push(`dangling links: ${dangling.toSorted().join(", ",)}`,);
  }

  // Empty-COMBO (P5 + L1 widening): any COMBO widget whose snapshot option
  // list is [] has no installed models behind it (e.g. ControlNetLoader on
  // an instance with an empty controlnet folder) — the server would 400, so
  // the row never lands. A bare ["COMBO"] tag (staticOptions null) means
  // options unknown, not empty, and never fires here. Membership stays
  // bound+select-only; runtime string params resolve at run time.
  errors.push(...comboErrors({ graph, snapshot, bindings, parameters: derived.parameters, },),);

  const matcher = Object.hasOwn(KIND_MATCHERS, expectedOutputKind.toLowerCase(),)
    ? KIND_MATCHERS[expectedOutputKind.toLowerCase() as keyof typeof KIND_MATCHERS]
    : undefined;

  const emitted = [...classes,].filter((className,) => matcher?.test(className,) ?? false);
  if (matcher === undefined || emitted.length === 0) {
    errors.push(
      `wrong output kind: expected ${expectedOutputKind}, graph classes [${[...classes,].toSorted().join(", ",)}]`,
    );
  }

  const injected = injectPlaceholders({ graph, bindings, },);
  const vars: SubstitutionVars = {};
  for (const parameter of derived.parameters) {
    const value = parameter.default;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      vars[parameter.name] = value;
    }
  }

  // Check coverage on the injected graph, before substitution: the
  // substitutor maps an unknown placeholder to "", so scanning the output
  // would always come back clean (the same reason `buildWorkflowGraph`
  // resolves the needed set from the body first).
  const unresolved = findUnresolvedPlaceholders(injected, vars,);
  if (unresolved.length > 0) {
    errors.push(`unresolved placeholders: ${unresolved.toSorted().join(", ",)}`,);
  } else {
    substituteWorkflow(injected, vars,);
  }

  return {
    workflowId: brand<"ProbeWorkflowId">(workflowId,),
    ok: errors.length === 0,
    parameters: derived.parameters.length,
    bindings: bindings.length,
    fanOut,
    errors,
  };
}
