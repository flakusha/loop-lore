// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-instance ownership and GPU-slot admission for simultaneous honkbox,
 * llama-swap and N llama.cpp instances.
 *
 * Pure in-memory state: no network, no globals, no timers. Instances are
 * isolated by id and there is deliberately no bulk "release all" operation —
 * every admission and release names one instance and one owner.
 */

/** Backend families this coordinator keeps distinct. */
export type BackendKind = "honkbox" | "llama-swap" | "llama.cpp";

/** Which side admits GPU work for an instance (mirrors honkbox's ledger rule). */
export type InstanceOwner = "honkbox" | "loop-lore";

/** Lifecycle of one registered instance. */
export type BackendStatus = "registered" | "admitted" | "released";

/** Why an operation did not take effect. */
export type DeferReason =
  | "unregistered"
  | "already_admitted"
  | "not_admitted"
  | "honkbox_managed"
  | "slot_claimed"
  | "local_admission_denied";

/** Declaration of one backend instance. All fields are app/config-derived, never request input. */
export interface BackendInstanceSpec {
  /** Stable, unique id — `${kind}:${port}` for spawned instances. */
  readonly id: string;
  readonly kind: BackendKind;
  /** Instance origin, trailing slashes normalized on registration. */
  readonly baseUrl: string;
  /** Models this instance owns; an empty set means "all warm models on this base". */
  readonly modelIds: readonly string[];
  /** Defaults to "loop-lore"; honkbox instances carry their own ledger. */
  readonly owner?: InstanceOwner;
  /** Stable local GPU slot claim; allocated on first admit when omitted. */
  readonly gpuSlot?: number;
  /** Credential for a non-loopback instance, if required. */
  readonly apiKey?: string;
}

/** Immutable observable state of one registered instance. */
export interface RegisteredBackendInstance {
  readonly id: string;
  readonly kind: BackendKind;
  readonly baseUrl: string;
  readonly modelIds: readonly string[];
  readonly owner: InstanceOwner;
  readonly status: BackendStatus;
  /** Declared slot claim, retained across release/re-admit. */
  readonly declaredSlot?: number;
  /** Slot currently held; present only while admitted. */
  readonly heldSlot?: number;
  readonly apiKey?: string;
}

/** Named outcomes — no silent/no-op fallthrough. */
export type BackendDecision =
  | { readonly kind: "admitted"; readonly instanceId: string; readonly gpuSlot: number }
  | { readonly kind: "deferred"; readonly instanceId: string; readonly reason: DeferReason }
  | {
    readonly kind: "released";
    readonly instanceId: string;
    readonly modelIds: readonly string[];
  }
  | {
    readonly kind: "owner_conflict";
    readonly instanceId: string;
    readonly expected: InstanceOwner;
    readonly observed: InstanceOwner;
  };

/** Registration outcome; a duplicate id is an error, not a decision. */
export type BackendRegistration =
  | { readonly ok: true; readonly value: RegisteredBackendInstance }
  | { readonly ok: false; readonly error: Error };

/** Per-instance coordinator. Create one per process; never share across tests. */
export interface MultiBackendCoordinator {
  /** Add one instance. @returns the registered record or a duplicate-id error. */
  register(spec: BackendInstanceSpec,): BackendRegistration;
  /**
   * Take a local GPU slot for one instance.
   * @param instanceId - registered instance
   * @param requestedOwner - side attempting admission (defaults to loop-lore)
   * @returns admitted, deferred or owner_conflict
   */
  admit(instanceId: string, requestedOwner?: InstanceOwner,): BackendDecision;
  /**
   * Release exactly one instance's slot and models.
   * @param instanceId - registered instance
   * @returns released or deferred; honkbox-owned instances are always deferred
   */
  release(instanceId: string,): BackendDecision;
  /** Instances loop-lore owns and currently holds — the only safe release targets. */
  releasable(): readonly RegisteredBackendInstance[];
  /** Snapshot of all instances in registration order. */
  snapshot(): readonly RegisteredBackendInstance[];
}

/**
 * @param claimed - slots currently held by admitted instances
 * @param preferred - stable declared claim, if any
 * @returns the slot to use, or undefined when the preferred one is taken
 */
function allocateSlot(claimed: ReadonlySet<number>, preferred?: number,): number | undefined {
  if (preferred !== undefined) {
    return claimed.has(preferred,) ? undefined : preferred;
  }

  let slot = 0;
  while (claimed.has(slot,)) {
    slot += 1;
  }

  return slot;
}

/**
 * Build an isolated coordinator.
 * @returns a fresh, empty coordinator
 */
export function createMultiBackendCoordinator(): MultiBackendCoordinator {
  const records = new Map<string, RegisteredBackendInstance>();
  const claimed = new Set<number>();

  return {
    register(spec,) {
      if (records.has(spec.id,)) {
        return { ok: false, error: new Error(`backend instance "${spec.id}" is already registered`,), };
      }

      const value: RegisteredBackendInstance = {
        id: spec.id,
        kind: spec.kind,
        baseUrl: spec.baseUrl.replace(/\/+$/, "",),
        modelIds: [...spec.modelIds,],
        owner: spec.owner ?? "loop-lore",
        status: "registered",
        declaredSlot: spec.gpuSlot,
        apiKey: spec.apiKey,
      };

      records.set(spec.id, value,);
      return { ok: true, value, };
    },

    admit(instanceId, requestedOwner = "loop-lore",) {
      const record = records.get(instanceId,);
      if (!record) {
        return { kind: "deferred", instanceId, reason: "unregistered", };
      }

      if (record.owner !== requestedOwner) {
        return {
          kind: "owner_conflict",
          instanceId,
          expected: record.owner,
          observed: requestedOwner,
        };
      }

      if (record.owner === "honkbox") {
        return { kind: "deferred", instanceId, reason: "honkbox_managed", };
      }

      if (record.status === "admitted") {
        return { kind: "deferred", instanceId, reason: "already_admitted", };
      }

      const slot = allocateSlot(claimed, record.declaredSlot,);
      if (slot === undefined) {
        return { kind: "deferred", instanceId, reason: "slot_claimed", };
      }

      claimed.add(slot,);
      records.set(instanceId, { ...record, status: "admitted", heldSlot: slot, },);
      return { kind: "admitted", instanceId, gpuSlot: slot, };
    },

    release(instanceId,) {
      const record = records.get(instanceId,);
      if (!record) {
        return { kind: "deferred", instanceId, reason: "unregistered", };
      }

      if (record.owner === "honkbox") {
        return { kind: "deferred", instanceId, reason: "honkbox_managed", };
      }

      if (record.status !== "admitted" || record.heldSlot === undefined) {
        return { kind: "deferred", instanceId, reason: "not_admitted", };
      }

      claimed.delete(record.heldSlot,);
      records.set(instanceId, { ...record, status: "released", heldSlot: undefined, },);
      return { kind: "released", instanceId, modelIds: record.modelIds, };
    },

    releasable() {
      return [...records.values(),].filter((record,) => record.owner === "loop-lore" && record.status === "admitted");
    },

    snapshot() {
      return [...records.values(),];
    },
  };
}
