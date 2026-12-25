// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pinned `/object_info` snapshot accessors.
 *
 * The snapshot is the offline stand-in for the live graph: it names every
 * widget a class owns and the order positional `widgets_values` follow.
 * Widget-type detection is structural — an input whose spec tag is a basic
 * type (`INT`, `FLOAT`, `STRING`, `BOOLEAN`, `COMBO`, …) renders as a widget
 * when unlinked; socket types (`MODEL`, `IMAGE`, `CLIP`, …) never do.
 *
 * Required pack pins live wherever presence is decided (see `convert.ts`):
 * `comfyui_controlnet_aux` e8b689a, `ComfyUI_IPAdapter_plus` b188a6c,
 * `comfyui-tooling-nodes` b3ae4aa, `comfyui-inpaint-nodes` bd6d8fd.
 *
 * @module comfyui-converter/object-info
 */
import type { ObjectInfoClass, ObjectInfoSnapshot, } from "./types";

/** Input spec tags that render as widgets when the slot is unlinked. */
const WIDGET_TAGS = new Set([
  "INT",
  "FLOAT",
  "STRING",
  "BOOLEAN",
  "COMBO",
  "NUMBER",
],);

/** Spec tag of a dynamic-combo input: a COMBO whose branch inputs depend on its value. */
const DYNAMIC_COMBO_TAG = "COMFY_DYNAMICCOMBO_V3";

/** Phantom widgets the frontend renders without an input behind them. */
const PHANTOM_WIDGETS: Readonly<Record<string, readonly string[]>> = {
  KSampler: ["control_after_generate",],
  LoadImage: ["upload",],
};

/** Position of a phantom widget relative to its anchor input. */
const PHANTOM_AFTER: Readonly<Record<string, string>> = {
  control_after_generate: "seed",
  upload: "image",
};

/** First element of an `/object_info` input spec: the socket/widget tag. */
function specTag(spec: unknown,): string {
  if (!Array.isArray(spec,) || spec.length === 0) { return "?"; }
  const first = spec[0];
  if (typeof first === "string") { return first; }
  if (Array.isArray(first,)) { return "COMBO"; }
  return "?";
}

/** Declared inputs of a class in `input_order` (required, then optional). */
export function orderedInputs(info: ObjectInfoClass,): string[] {
  const order = info.input_order;
  if (order && (order.required || order.optional)) {
    return [...(order.required ?? []), ...(order.optional ?? []),];
  }

  const input = info.input;
  if (!input) { return []; }
  return [...Object.keys(input.required ?? {},), ...Object.keys(input.optional ?? {},),];
}

/**
 * Declared spec of one input (required wins over optional), if any.
 * Classification is by tag alone: socket types (MODEL, LATENT, IMAGE,
 * CONDITIONING, pack customs) transport links only, so a widget slot per
 * primitive input aligns positional values exactly.
 */
export function inputSpec(info: ObjectInfoClass, name: string,): unknown {
  return info.input?.required?.[name] ?? info.input?.optional?.[name];
}

/**
 * Whether a spec renders as a widget when unlinked: primitive tags plus the
 * dynamic-combo controller tag (its branch inputs carry their own tags).
 */
export function isWidgetSpec(spec: unknown,): boolean {
  const tag = specTag(spec,);
  // Compound pack tags (WAS `COMBO,STRING`, `FLOAT,NUMBER,ARRAY`) render one
  // widget accepting several primitive types; socket compounds such as
  // `IMAGE,MASK` contain no primitive component and stay link-only.
  return tag.split(",",).some((part,) => WIDGET_TAGS.has(part,)) || tag === DYNAMIC_COMBO_TAG;
}

/** One branch input of a dynamic combo, in branch declaration order. */
export interface DynamicBranchInput {
  readonly name: string;
  readonly spec: unknown;
}

/** One selectable branch of a dynamic combo (`options[].key`). */
export interface DynamicBranch {
  readonly key: string;
  readonly inputs: readonly DynamicBranchInput[];
}

/**
 * Branches of a `COMFY_DYNAMICCOMBO_V3` spec, or undefined when the spec is
 * not a dynamic combo or its `options` shape is malformed (fail closed:
 * callers report the controller subtree unresolved instead of guessing).
 */
export function dynamicComboOptions(spec: unknown,): DynamicBranch[] | undefined {
  if (!Array.isArray(spec,) || specTag(spec,) !== DYNAMIC_COMBO_TAG) { return undefined; }
  const meta = spec[1];
  if (typeof meta !== "object" || meta === null) { return undefined; }
  const options = (meta as { options?: unknown }).options;
  if (!Array.isArray(options,)) { return undefined; }
  const branches: DynamicBranch[] = [];
  for (const option of options) {
    if (typeof option !== "object" || option === null) { return undefined; }
    const candidate = option as { key?: unknown; inputs?: { required?: unknown; optional?: unknown } };
    if (typeof candidate.key !== "string") { return undefined; }
    const inputs: DynamicBranchInput[] = [];
    for (const group of [candidate.inputs?.required, candidate.inputs?.optional,]) {
      if (group === undefined) { continue; }
      if (typeof group !== "object" || group === null || Array.isArray(group,)) { return undefined; }
      for (const [name, branchSpec,] of Object.entries(group,)) {
        inputs.push({ name, spec: branchSpec, },);
      }
    }

    branches.push({ key: candidate.key, inputs, },);
  }

  return branches;
}

/** Whether a spec carries the dynamic-combo tag (options may still be malformed). */
export function isDynamicComboSpec(spec: unknown,): boolean {
  return specTag(spec,) === DYNAMIC_COMBO_TAG;
}

/** Append `dotted` and, for a selected dynamic branch, its widget inputs. */
function appendExpanded(
  out: string[],
  seen: Set<string>,
  dotted: string,
  spec: unknown,
  controlling: ReadonlyMap<string, unknown>,
): void {
  if (seen.has(dotted,)) { return; }
  seen.add(dotted,);
  out.push(dotted,);
  const branches = dynamicComboOptions(spec,);
  if (branches === undefined) { return; }
  const branch = branches.find((candidate,) => candidate.key === controlling.get(dotted,));
  if (branch === undefined) { return; }
  for (const input of branch.inputs) {
    if (isWidgetSpec(input.spec,)) {
      appendExpanded(out, seen, `${dotted}.${input.name}`, input.spec, controlling,);
    }
  }
}

/** Splice frontend phantom widgets after their anchor input. */
export function splicePhantoms(names: string[], className: string,): string[] {
  const phantoms = PHANTOM_WIDGETS[className] ?? [];
  if (phantoms.length === 0) { return names; }
  const placed = [...names,];
  for (const phantom of phantoms) {
    if (placed.includes(phantom,)) { continue; }
    const anchor = PHANTOM_AFTER[phantom];
    const at = anchor === undefined ? -1 : placed.indexOf(anchor,);
    placed.splice(at < 0 ? placed.length : at + 1, 0, phantom,);
  }

  return placed;
}

/**
 * Dotted widget names of dynamic-combo branches that the frontend drops
 * because a different branch is selected. Only subtrees whose controlling
 * chain fully resolves to known option keys count; unknown selections stay
 * reportable (fail closed) rather than being silently dropped.
 */
export function unselectedDynamicBranchNames(
  info: ObjectInfoClass,
  controlling: ReadonlyMap<string, unknown>,
): Set<string> {
  const dropped = new Set<string>();
  const collectAll = (dotted: string, spec: unknown,): void => {
    const branches = dynamicComboOptions(spec,);
    if (branches === undefined) { return; }
    for (const branch of branches) {
      for (const input of branch.inputs) {
        if (!isWidgetSpec(input.spec,)) { continue; }
        const child = `${dotted}.${input.name}`;
        dropped.add(child,);
        collectAll(child, input.spec,);
      }
    }
  };

  const selectedNames = new Set<string>();
  const walkSelected = (dotted: string, spec: unknown,): void => {
    const branches = dynamicComboOptions(spec,);
    if (branches === undefined) { return; }
    const selected = branches.find((candidate,) => candidate.key === controlling.get(dotted,));
    if (selected === undefined) { return; }
    for (const branch of branches) {
      if (branch === selected) { continue; }
      for (const input of branch.inputs) {
        if (!isWidgetSpec(input.spec,)) { continue; }
        const child = `${dotted}.${input.name}`;
        dropped.add(child,);
        collectAll(child, input.spec,);
      }
    }

    for (const input of selected.inputs) {
      if (isWidgetSpec(input.spec,)) {
        const child = `${dotted}.${input.name}`;
        selectedNames.add(child,);
        walkSelected(child, input.spec,);
      }
    }
  };

  for (const name of orderedInputs(info,)) {
    const spec = inputSpec(info, name,);
    if (spec !== undefined) { walkSelected(name, spec,); }
  }

  // Branch input names can repeat across branches (e.g. `bit_depth` in
  // every SaveImageAdvanced format); a selected name is never dropped.
  for (const name of selectedNames) { dropped.delete(name,); }

  return dropped;
}

/**
 * Positional widget sequence for a class: widget-type inputs in declaration
 * order, with frontend phantom widgets (e.g. KSampler control_after_generate)
 * spliced after their anchor. Dynamic-combo controllers contribute their
 * selected branch dotted widget inputs (recursively) when `controlling`
 * carries the controller value; without a known selection only the
 * controller itself is listed.
 */
export function widgetOrder(
  info: ObjectInfoClass,
  className: string,
  controlling: ReadonlyMap<string, unknown> = new Map(),
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const name of orderedInputs(info,)) {
    const spec = inputSpec(info, name,);
    if (spec !== undefined && isWidgetSpec(spec,)) {
      appendExpanded(names, seen, name, spec, controlling,);
    }
  }

  return splicePhantoms(names, className,);
}

/** Look up a class in the snapshot; undefined when the server lacks it. */
export function lookupClass(snapshot: ObjectInfoSnapshot, className: string,): ObjectInfoClass | undefined {
  return snapshot[className];
}

/**
 * Phantom widgets of a class: they align positional values but never reach
 * the API graph (UI-only controls like the seed randomize toggle).
 */
export function phantomWidgets(className: string,): readonly string[] {
  return PHANTOM_WIDGETS[className] ?? [];
}

/**
 * Project live `/object_info` node info onto the pinned snapshot shape.
 *
 * Live entries carry `display_name`/`category`/`output` the converter never
 * reads, plus a `hidden` input group whose bare-string specs would violate
 * the snapshot’s `unknown[]` spec type — all dropped here. The snapshot
 * keeps `input` verbatim (COMBO option lists and bounds included) and
 * synthesizes `input_order` from declaration key order, which positional
 * widget mapping falls back to. A live entry missing `input` (or null)
 * projects to an empty `input`/`input_order` rather than throwing, matching
 * `orderedInputs`/`inputSpec` on the same malformed shape.
 * @param info - Live node info keyed by class name
 * @returns {ObjectInfoSnapshot}
 */
export function snapshotOf(
  info: Readonly<
    Record<
      string,
      { input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> } | null } | null | undefined
    >
  >,
): ObjectInfoSnapshot {
  const snapshot: Record<string, ObjectInfoSnapshot[string]> = {};
  for (const [name, entry,] of Object.entries(info,)) {
    const required = Object.keys(entry?.input?.required ?? {},);
    const optional = Object.keys(entry?.input?.optional ?? {},);
    snapshot[name] = {
      input: {
        required: entry?.input?.required as Record<string, readonly unknown[]> | undefined,
        optional: entry?.input?.optional as Record<string, readonly unknown[]> | undefined,
      },
      input_order: { required, optional, },
    };
  }

  return snapshot;
}
