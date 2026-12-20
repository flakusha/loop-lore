// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend-only virtual nodes: `GetNode` / `SetNode` / `PrimitiveNode`.
 *
 * These classes are absent from the server `/object_info` snapshot, so the
 * editor never submits them: `SetNode` stores its input under a name,
 * `GetNode` consumers rewire to that stored source, and `PrimitiveNode`
 * emits as the concrete server primitive class for its declared output
 * type. Resolution is a behaviour port (comfy-cli `_UI_ONLY_NODE_TYPES`
 * tracers, tscomfy `importUi` — facts only, no code copied; see
 * `.tmp/research/comfyui-external-conversion-tools-2026-12-20.md` §3 gap 1).
 *
 * Semantics chosen:
 * - Set/Get variable scope is the flattened subgraph instance
 *   (`FlatNode.instanceId`, `""` at top level): flattening inlines inner
 *   nodes, so same-named Sets in different instances stay independent and
 *   a top-level Get never resolves through a subgraph Set (its consumers
 *   prune and report, never a silent cross-boundary wire).
 * - Duplicate live `SetNode` names in one scope fail closed — the
 *   frontend treats them as a user error and picks none; a fabricated
 *   first-wins pick would hide the mistake.
 * - A `SetNode` with no linked input but an extra widget value stores
 *   that constant; `GetNode` consumers receive it inline (the same
 *   literal `wire.ts` writes for widget inputs), not via a synthetic
 *   Primitive node.
 * - Only live-mode (0/1/3) Get/Set nodes register. Muted Gets/Sets are
 *   dropped by the caller's mode pruning; bypassed Gets keep the existing
 *   bypass passthrough path (a Get has no input to pass through).
 * - `PrimitiveNode` converts only when its declared output type maps to
 *   a concrete class present in the snapshot; otherwise the caller falls
 *   through to the existing unknown-class failure (never fabricated).
 *
 * @module comfyui-converter/virtuals
 */
import type { FlatNode, } from "./flatten";
import type { FlatLink, } from "./links";
import { lookupClass, } from "./object-info";
import type { ObjectInfoSnapshot, UiNode, } from "./types";
import { ConverterError, } from "./types";

/** Frontend-only virtual node kinds handled here; `Reroute` stays in convert.ts. */
export type VirtualKind = "get" | "set" | "primitive";

/** Which virtual kind a UI node type names, if any. */
export function virtualKind(type: string,): VirtualKind | null {
  if (type === "GetNode") { return "get"; }
  if (type === "SetNode") { return "set"; }
  if (type === "PrimitiveNode") { return "primitive"; }
  return null;
}

/** One registered live `SetNode`: the flat node plus its variable name. */
export interface VirtualSet {
  readonly flat: FlatNode;
  readonly name: string;
}

/** One registered live `GetNode`; `name` is undefined when the node carries none. */
export interface VirtualGet {
  readonly flat: FlatNode;
  readonly name: string | undefined;
}

/** Live Get/Set registry: sets keyed by `scope␀name`, gets by flat id. */
export interface VirtualRegistry {
  readonly sets: ReadonlyMap<string, VirtualSet>;
  readonly gets: ReadonlyMap<string, VirtualGet>;
}

/** Where a resolved `GetNode` value comes from: a live link or a widget constant. */
export type VirtualSource =
  | { readonly kind: "link"; readonly id: string; readonly slot: number }
  | { readonly kind: "value"; readonly value: unknown };

const LIVE_MODES = new Set([0, 1, 3,],);
const NAME_WIDGET_KEYS = ["value", "name", "text",] as const;

/** Variable scope of a flattened node: its subgraph instance, or top level. */
function scopeOf(flat: FlatNode,): string {
  return flat.instanceId ?? "";
}

function setKey(scope: string, name: string,): string {
  return `${scope}␀${name}`;
}

/**
 * Variable name carried by a Get/Set node. Canonical frontend shape is a
 * single text widget: positional `widgets_values[0]`, falling back to a
 * named `value`/`name`/`text` widget.
 */
export function virtualName(node: UiNode,): string | undefined {
  const positional = node.widgets_values?.[0];
  if (typeof positional === "string" && positional !== "") { return positional; }
  const named = node.widgets_values_named ?? {};
  for (const key of NAME_WIDGET_KEYS) {
    const candidate = named[key];
    if (typeof candidate === "string" && candidate !== "") { return candidate; }
  }

  return undefined;
}

/**
 * Constant stored by an unlinked `SetNode`: a named widget that is not the
 * variable-name widget, else the second positional widget (the first holds
 * the name). Undefined when the Set carries no constant.
 */
function setConstantValue(node: UiNode,): unknown {
  const named = node.widgets_values_named ?? {};
  for (const [key, value,] of Object.entries(named,)) {
    if ((NAME_WIDGET_KEYS as readonly string[]).includes(key,) || value === undefined) { continue; }
    return value;
  }

  return node.widgets_values?.[1];
}

/**
 * Collect live-mode Get/Set registrations from flattened nodes.
 * @throws {ConverterError} On duplicate live Set names within one scope.
 */
export function collectVirtuals(nodes: readonly FlatNode[],): VirtualRegistry {
  const sets = new Map<string, VirtualSet>();
  const gets = new Map<string, VirtualGet>();
  for (const flat of nodes) {
    if (!LIVE_MODES.has(flat.node.mode ?? 0,)) { continue; }
    const kind = virtualKind(flat.node.type,);
    if (kind === "set") {
      const name = virtualName(flat.node,);
      if (name === undefined) { continue; }
      const key = setKey(scopeOf(flat,), name,);
      const existing = sets.get(key,);
      if (existing !== undefined) {
        throw new ConverterError({
          kind: "malformed-workflow",
          detail: `duplicate SetNode name "${name}" (nodes ${existing.flat.flatId}, ${flat.flatId})`,
        },);
      }

      sets.set(key, { flat, name, },);
    } else if (kind === "get") {
      gets.set(flat.flatId, { flat, name: virtualName(flat.node,), },);
    }
  }

  return { sets, gets, };
}

/**
 * Resolve a live `GetNode` to its Set source: the Set's linked input
 * origin (chained through further Gets), or its widget constant.
 * Null when no matching live Set exists, the Set is unlinked without a
 * constant, or the Get/Set chain cycles.
 */
export function resolveVirtualSource(
  getId: string,
  linksById: ReadonlyMap<number, FlatLink>,
  registry: VirtualRegistry,
): VirtualSource | null {
  return resolveGet(getId, linksById, registry, new Set(),);
}

function resolveGet(
  getId: string,
  linksById: ReadonlyMap<number, FlatLink>,
  registry: VirtualRegistry,
  seen: Set<string>,
): VirtualSource | null {
  if (seen.has(getId,)) { return null; }
  const get = registry.gets.get(getId,);
  if (get?.name === undefined) { return null; }
  seen.add(getId,);
  const set = registry.sets.get(setKey(scopeOf(get.flat,), get.name,),);
  if (set === undefined) { return null; }
  const input = (set.flat.node.inputs ?? []).find((slot,) => slot.link !== null && slot.link !== undefined);
  if (input === undefined) {
    const value = setConstantValue(set.flat.node,);
    return value === undefined ? null : { kind: "value", value, };
  }

  const link = linksById.get(input.link ?? -1,);
  if (link === undefined) { return null; }
  if (registry.gets.has(link.originId,)) {
    return resolveGet(link.originId, linksById, registry, seen,);
  }

  return { kind: "link", id: link.originId, slot: link.originSlot, };
}

/** Declared PrimitiveNode output type → concrete server primitive class. */
const PRIMITIVE_CLASSES: Readonly<Record<string, string>> = {
  INT: "PrimitiveInt",
  FLOAT: "PrimitiveFloat",
  STRING: "PrimitiveString",
  BOOLEAN: "PrimitiveBoolean",
};

/**
 * Rewrite a live `PrimitiveNode` to its concrete server primitive class
 * (`PrimitiveInt`/`PrimitiveFloat`/`PrimitiveString`/`PrimitiveBoolean`)
 * with the widget value under `value`. Null when the declared output type
 * is unmapped, the class is absent from the snapshot, or no value is
 * carried — callers fail closed through the unknown-class path.
 */
export function convertPrimitiveNode(
  flat: FlatNode,
  snapshot: ObjectInfoSnapshot,
): FlatNode | null {
  const { node, } = flat;
  const declaredRaw = node.outputs?.[0]?.type ?? node.outputs?.[0]?.name;
  if (declaredRaw === undefined) { return null; }
  const declared = declaredRaw.trim().toUpperCase();
  const classType = PRIMITIVE_CLASSES[declared];
  if (classType === undefined || lookupClass(snapshot, classType,) === undefined) { return null; }
  const value = node.widgets_values_named?.["value"] ?? node.widgets_values?.[0];
  if (value === undefined) { return null; }
  return {
    ...flat,
    node: {
      ...node,
      type: classType,
      inputs: [],
      outputs: (node.outputs ?? []).map((output, index,) =>
        index === 0 ? { ...output, name: declared, type: declared, } : output
      ),
      widgets_values: [value,],
      widgets_values_named: { value, },
    },
  };
}
