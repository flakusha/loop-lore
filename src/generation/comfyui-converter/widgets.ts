// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Widget value mapping: named-first, positional fallback, hidden preserved.
 *
 * `widgets_values_named` wins when present — positional `widgets_values` is
 * fragile across pack edits (see `types.ts` attribution). The positional
 * fallback resolves order through the snapshot's `input_order` (see
 * `object-info.ts`). Hidden JSON widgets (INPUT_TYPES `hidden: true`, e.g.
 * the Director's `timeline_data`/`builder_state`) are real inputs and are
 * preserved; frontend-only DOM widgets (`serialize === false`) are dropped.
 * Array values are wrapped `{ __value__: [...] }` for the API validator.
 * Dynamic-combo controllers (`COMFY_DYNAMICCOMBO_V3`) expand to the selected
 * branch's dotted inputs (`format.bit_depth`); unselected-branch keys are
 * dropped like the frontend drops them, unknown selections fail closed.
 * Unmapped values are reported, never silently dropped.
 *
 * @module comfyui-converter/widgets
 */
import {
  dynamicComboOptions,
  inputSpec,
  isDynamicComboSpec,
  isWidgetSpec,
  lookupClass,
  orderedInputs,
  phantomWidgets,
  splicePhantoms,
  unselectedDynamicBranchNames,
  widgetOrder,
} from "./object-info";
import type { ObjectInfoSnapshot, UiNode, UnresolvedInput, } from "./types";

/** Frontend-only widgets dropped per class (`serialize === false` in pack JS). */
const DEFAULT_SERIALIZE_FALSE: Readonly<Record<string, readonly string[]>> = {
  MiniMaxH3Director: ["minimax_h3_director_ui",],
  DaSiWa_SeedControl: ["dasiwa_seed_control_ui",],
  DaSiWa_EnhancedVideoCombine: ["video_preview",],
  ModelPreviewOverrideKJ: ["preview",],
  DaSiWa_Watermark: ["upload",],
  DaSiWa_LTX2LoraLoader: ["lora_stack_ui",],
};

/** Names of inputs currently fed by a link (widgets lose to links). */
export function linkedInputNames(node: UiNode,): Set<string> {
  const names = new Set<string>();
  for (const input of node.inputs ?? []) {
    if (input.link !== null && input.link !== undefined) { names.add(input.name,); }
  }

  return names;
}

/** Wrap array values the way the API validator expects. */
export function apiWidgetValue(value: unknown,): unknown {
  if (Array.isArray(value,)) { return { __value__: value, }; }
  return value;
}

/** Merge caller overrides over the pack-attested serialize-false table. */
function serializeFalseFor(
  className: string,
  overrides: Readonly<Record<string, readonly string[]>> | undefined,
): Set<string> {
  const base = DEFAULT_SERIALIZE_FALSE[className] ?? [];
  const extra = overrides?.[className] ?? [];
  return new Set([...base, ...extra,],);
}

export interface WidgetMapping {
  readonly values: Map<string, unknown>;
  readonly unresolved: UnresolvedInput[];
}

/**
 * Map one node's widget values onto its unlinked inputs.
 * @param nodeId - Flattened (final) node id for the report.
 * @throws Never throws — unmapped values land in `unresolved`.
 */
export function mapWidgets(
  node: UiNode,
  nodeId: string,
  snapshot: ObjectInfoSnapshot,
  options: { readonly serializeFalseWidgets?: Readonly<Record<string, readonly string[]>> } = {},
): WidgetMapping {
  const values = new Map<string, unknown>();
  const unresolved: UnresolvedInput[] = [];
  const info = lookupClass(snapshot, node.type,);
  const linked = linkedInputNames(node,);
  const dropped = serializeFalseFor(node.type, options.serializeFalseWidgets,);
  const phantoms = new Set(phantomWidgets(node.type,),);
  const named = node.widgets_values_named ?? {};
  const namedKeys = Object.keys(named,);
  if (namedKeys.length > 0) {
    const controlling = new Map(Object.entries(named,),);
    const order = info === undefined ? [] : widgetOrder(info, node.type, controlling,);
    const unselected = info === undefined
      ? new Set<string>()
      : unselectedDynamicBranchNames(info, controlling,);

    const known = new Set(order,);
    for (const key of namedKeys) {
      if (dropped.has(key,) || phantoms.has(key,)) { continue; }
      if (linked.has(key,)) { continue; }
      // The frontend serialises only the selected dynamic-combo branch;
      // stale keys from another branch are dropped the same way, never
      // reported unresolved.
      if (unselected.has(key,)) { continue; }
      if (info !== undefined && !known.has(key,)) {
        unresolved.push({ node: nodeId, input: key, },);
        continue;
      }

      values.set(key, apiWidgetValue(named[key],),);
    }

    return { values, unresolved, };
  }

  const positional = node.widgets_values ?? [];
  if (positional.length === 0 || info === undefined) {
    positional.forEach((value, index,) => {
      if (value === undefined) { return; }
      unresolved.push({ node: nodeId, input: `widgets[${String(index,)}]`, },);
    },);

    return { values, unresolved, };
  }

  // Positional values cover every widget — including linked ones, whose stored
  // value link wiring overwrites afterwards. Filtering linked inputs here would
  // shift every later value (seen on EmptyFlux2LatentImage with linked width).
  // Dynamic-combo controllers expand in place: the value at the controller
  // slot selects the branch whose widget inputs follow it positionally
  // (recursively for nested controllers). An unknown selection or a
  // malformed dynamic spec truncates the walk, so remaining values stay
  // unresolved instead of shifting onto later inputs.
  const walked: string[] = [];
  let truncated = false;
  const visit = (dotted: string, spec: unknown,): void => {
    if (truncated) { return; }
    if (dropped.has(dotted,)) {
      // A serialize-false dynamic controller drops its whole branch
      // subtree positionally; without truncation the branch values would
      // silently shift onto later inputs. Fail closed instead.
      if (isDynamicComboSpec(spec,)) { truncated = true; }
      return;
    }

    walked.push(dotted,);
    const branches = dynamicComboOptions(spec,);
    if (branches === undefined) {
      if (isDynamicComboSpec(spec,)) { truncated = true; }
      return;
    }

    const branch = branches.find((candidate,) => candidate.key === positional[walked.length - 1]);
    if (branch === undefined) {
      truncated = true;
      return;
    }

    for (const input of branch.inputs) {
      if (isWidgetSpec(input.spec,)) { visit(`${dotted}.${input.name}`, input.spec,); }
    }
  };

  for (const name of orderedInputs(info,)) {
    if (truncated) { break; }
    const spec = inputSpec(info, name,);
    if (spec !== undefined && isWidgetSpec(spec,)) { visit(name, spec,); }
  }

  const order = splicePhantoms(walked, node.type,).filter((name,) => !dropped.has(name,));
  positional.forEach((value, index,) => {
    const name = order[index];
    if (name === undefined) {
      unresolved.push({ node: nodeId, input: `widgets[${String(index,)}]`, },);
      return;
    }

    if (phantoms.has(name,)) { return; }
    values.set(name, apiWidgetValue(value,),);
  },);

  return { values, unresolved, };
}
