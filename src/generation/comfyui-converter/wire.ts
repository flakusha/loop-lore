// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-node wiring: widgets, promoted overrides, then link inputs.
 *
 * Widget values land first; promoted subgraph values overwrite by input
 * name; link references (`[originId, originSlot]`) win last. Links from
 * mode-4 bypassed nodes rewire to the bypassed node's matching linked
 * input (multi-hop); inputs whose source vanished otherwise are pruned
 * and reported.
 *
 * @module comfyui-converter/wire
 */
import { TERMINAL_SINK_CLASSES, } from "../workflow-loader/workflow-validation";
import type { FlatNode, } from "./flatten";
import type { FlatLink, } from "./links";
import { ConverterError, UNREFERENCED_LIVE_CLASSES, } from "./types";
import type {
  ApiGraph,
  ConversionResult,
  ConvertOptions,
  ObjectInfoSnapshot,
  PrunedDangling,
  UiNode,
  UnresolvedInput,
} from "./types";
import { resolveVirtualSource, type VirtualRegistry, } from "./virtuals";
import { apiWidgetValue, linkedInputNames, mapWidgets, } from "./widgets";

/** Nodes that survived pruning, by flattened id. */
export interface LiveSet {
  readonly nodes: FlatNode[];
  readonly byId: Map<string, FlatNode>;
  readonly mutedDropped: string[];
  readonly bypassedDropped: string[];
  /** Mode-4 nodes by flattened id; consumers rewire through them. */
  readonly bypassedById: ReadonlyMap<string, FlatNode>;
  readonly notesSkipped: string[];
  /** Live Get/Set registry; absent on hand-built sets (no virtual rewiring). */
  readonly virtuals?: VirtualRegistry;
}

export interface WireState {
  readonly graph: ApiGraph;
  readonly unresolved: UnresolvedInput[];
  readonly pruned: PrunedDangling[];
  readonly packSeen: Map<string, { cnr_id?: string; ver?: string }>;
}

export function emptyWireState(): WireState {
  return { graph: {}, unresolved: [], pruned: [], packSeen: new Map(), };
}

/** Pack identity from UI properties (`_meta.cnr_id`/`ver` downstream). */
function recordPack(state: WireState, node: UiNode,): { cnr_id?: string; ver?: string } {
  const props = node.properties ?? {};
  const cnr_id = typeof props.cnr_id === "string" ? props.cnr_id : undefined;
  const ver = typeof props.ver === "string" ? props.ver : undefined;
  if (!state.packSeen.has(node.type,)) { state.packSeen.set(node.type, { cnr_id, ver, },); }
  return { cnr_id, ver, };
}

/** Whether a bypassed node input slot can pass a link of `linkType` through. */
function passthroughMatches(slotType: string, linkType: string,): boolean {
  return slotType === "*" || linkType === "*" ||
    slotType.split(",",).map((part,) => part.trim()).includes(linkType,);
}

/**
 * Resolve a link origin through mode-4 bypassed nodes to a live source:
 * the bypassed node's first linked input of matching type, chained
 * multi-hop through further bypassed nodes. Null when no passthrough
 * exists (muted origin, no matching linked input, or a cycle).
 */
function resolveBypassOrigin(
  originId: string,
  originSlot: number,
  linkType: string,
  linksById: Map<number, FlatLink>,
  live: LiveSet,
  seen: Set<string>,
): [string, number,] | null {
  if (live.byId.has(originId,)) { return [originId, originSlot,]; }
  const bypassed = live.bypassedById.get(originId,);
  if (bypassed === undefined || seen.has(originId,)) { return null; }
  seen.add(originId,);
  for (const slot of bypassed.node.inputs ?? []) {
    if (slot.link === null || slot.link === undefined) { continue; }
    const inner = linksById.get(slot.link,);
    if (inner === undefined || !passthroughMatches(slot.type, linkType,)) { continue; }
    // Clone per branch: a dead-end first branch must not poison
    // sibling branches through the same bypassed node (diamonds).
    const resolved = resolveBypassOrigin(
      inner.originId,
      inner.originSlot,
      inner.type,
      linksById,
      live,
      new Set(seen,),
    );

    if (resolved !== null) { return resolved; }
  }

  return null;
}

/**
 * Resolve a live `GetNode` consumer input to its API value: the Set source
 * link (through bypass passthrough when needed) or the Set widget constant
 * inlined. Null prunes (reported by the caller); a bypassed dead-end into a
 * terminal sink throws like an ordinary bypass origin.
 * @throws {ConverterError} When a bypassed Set source has no passthrough into a terminal sink
 */
function virtualInputValue(
  getId: string,
  consumerId: string,
  consumerType: string,
  inputName: string,
  linkType: string,
  linksById: Map<number, FlatLink>,
  registry: VirtualRegistry,
  live: LiveSet,
): unknown {
  const source = resolveVirtualSource(getId, linksById, registry,);
  if (source?.kind === "value") { return apiWidgetValue(source.value,); }
  if (source?.kind !== "link" || source.id === consumerId) { return null; }
  if (live.byId.has(source.id,)) { return [source.id, source.slot,]; }
  const rewired = resolveBypassOrigin(source.id, source.slot, linkType, linksById, live, new Set(),);
  if (rewired !== null) { return rewired; }
  if (
    live.bypassedById.has(source.id,) && TERMINAL_SINK_CLASSES.has(consumerType,) &&
    !UNREFERENCED_LIVE_CLASSES.has(consumerType,)
  ) {
    throw new ConverterError({
      kind: "bypass-no-passthrough",
      node: source.id,
      consumer: consumerId,
      input: inputName,
    },);
  }

  return null;
}

/**
 * Wire one node: widgets, promoted overrides, then link inputs.
 * @throws {ConverterError} When a bypassed origin has no passthrough into a terminal sink
 */
export function wireNode(
  flat: FlatNode,
  linksById: Map<number, FlatLink>,
  live: LiveSet,
  snapshot: ObjectInfoSnapshot,
  promoted: Map<string, Map<string, unknown>>,
  boundaryIds: Set<string>,
  state: WireState,
  options: ConvertOptions,
): void {
  const { node, flatId, } = flat;
  const mapping = mapWidgets(node, flatId, snapshot, options,);
  state.unresolved.push(...mapping.unresolved,);
  const inputs: Record<string, unknown> = {};
  for (const [name, value,] of mapping.values) { inputs[name] = value; }
  for (const [name, value,] of promoted.get(flatId,) ?? []) {
    inputs[name] = Array.isArray(value,) ? { __value__: value, } : value;
  }

  const uiInputs = node.inputs ?? [];
  const linked = linkedInputNames(node,);
  for (const name of linked) {
    const slotIndex = uiInputs.findIndex((slot,) => slot.name === name);
    const slot = uiInputs[slotIndex];
    const link = linksById.get(slot?.link ?? -1,);
    if (link === undefined || boundaryIds.has(link.originId,)) {
      state.pruned.push({ node: flatId, input: name, from: link === undefined ? "unknown" : link.originId, },);
      continue;
    }

    const virtuals = live.virtuals;
    if (virtuals?.gets.has(link.originId,)) {
      const resolved = virtualInputValue(link.originId, flatId, node.type, name, link.type, linksById, virtuals, live,);
      if (resolved !== null) {
        inputs[name] = resolved;
        continue;
      }

      state.pruned.push({ node: flatId, input: name, from: link.originId, },);
      continue;
    }

    if (!live.byId.has(link.originId,)) {
      const bypassed = live.bypassedById.get(link.originId,);
      const rewired = bypassed === undefined
        ? null
        : resolveBypassOrigin(link.originId, link.originSlot, link.type, linksById, live, new Set(),);

      if (rewired !== null) {
        inputs[name] = rewired;
        continue;
      }

      if (
        bypassed !== undefined && TERMINAL_SINK_CLASSES.has(node.type,) && !UNREFERENCED_LIVE_CLASSES.has(node.type,)
      ) {
        throw new ConverterError({
          kind: "bypass-no-passthrough",
          node: link.originId,
          consumer: flatId,
          input: name,
        },);
      }

      state.pruned.push({ node: flatId, input: name, from: link.originId, },);
      continue;
    }

    inputs[name] = [link.originId, link.originSlot,];
  }

  const pack = recordPack(state, node,);
  const metaTitle = node.title;
  state.graph[flatId] = {
    inputs,
    class_type: node.type,
    _meta: {
      ...(metaTitle === undefined ? {} : { title: metaTitle, }),
      ...(pack.cnr_id === undefined ? {} : { cnr_id: pack.cnr_id, }),
      ...(pack.ver === undefined ? {} : { ver: pack.ver, }),
    },
  };
}

/** Unreferenced ids whose class the editor submits live without links. */
function unreferencedLive(graph: ApiGraph,): string[] {
  const referenced = new Set<string>();
  for (const node of Object.values(graph,)) {
    for (const value of Object.values(node.inputs,)) {
      if (Array.isArray(value,) && typeof value[0] === "string") { referenced.add(value[0],); }
    }
  }

  const live: string[] = [];
  for (const [id, node,] of Object.entries(graph,)) {
    if (referenced.has(id,)) { continue; }
    if (UNREFERENCED_LIVE_CLASSES.has(node.class_type,)) { live.push(id,); }
  }

  return live;
}

/** Assemble the report tail from wiring state. */
export function wireReport(state: WireState, live: LiveSet,): ConversionResult["report"] {
  return {
    mutedDropped: live.mutedDropped,
    bypassedDropped: live.bypassedDropped,
    notesSkipped: live.notesSkipped,
    unresolvedInputs: state.unresolved,
    prunedDangling: state.pruned,
    packIdentity: [...state.packSeen,].map(([cls, pack,],) => ({ class: cls, ...pack, })),
    nodeCount: live.nodes.length,
    unreferencedLive: unreferencedLive(state.graph,),
  };
}
