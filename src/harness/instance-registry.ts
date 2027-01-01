// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Resource-bounded registry for shared LSP/AST-style instances.
 *
 * Contract: only saved/HEAD content may be shared. LSP open-document views
 * and credentials stay per connection/agent (`src/integrations/lsp/handler.ts`
 * binds one principal per handler); a lease carries no document map.
 *
 * ponytail: lazy safe default is a 10-minute idle TTL with cap 2; eviction is
 * driven by acquire()/sweep(), no background timer. Add a timer/scheduler/daemon
 * only if measured memory pressure demands proactive eviction.
 */
import { realpathSync, } from "node:fs";
import { jsonStringifyOr, } from "../utils";

/** Immutable identity: canonical root, checkout HEAD, toolchain, principal. */
export interface InstanceKey {
  canonicalRoot: string;
  head: string;
  toolchain: string;
  principal: string;
}

/** Fail-closed reasons an acquire cannot hand out an instance. */
export interface RegistryError {
  code: "invalid_root" | "capacity";
  message: string;
}

/** A reference to a shared instance; `dispose` is idempotent. */
export interface InstanceLease<T,> {
  readonly key: InstanceKey;
  readonly instance: T;
  dispose(): void;
}

/** Typed acquire outcome — refusals are values, never throws. */
export type AcquireResult<T,> =
  | { ok: true; lease: InstanceLease<T> }
  | { ok: false; error: RegistryError };

/** Uncanonicalized caller inputs; the registry resolves `root` itself. */
export interface AcquireParams {
  root: string;
  head: string;
  toolchain: string;
  principal: string;
}

/** All side effects are injected; nothing here spawns a process. */
export interface RegistryOptions<T,> {
  /** Spawn factory, called at most once per key and only after capacity passes. */
  create: (key: InstanceKey,) => T;
  /** Disposer, called once per idle-evicted instance. */
  dispose?: (instance: T, key: InstanceKey,) => void | Promise<void>;
  /** Live-instance ceiling; defaults to 2. */
  maxInstances?: number;
  /** Idle lifetime before eviction; defaults to 600_000 ms (10 minutes). */
  idleTtlMs?: number;
  /** Injected clock for deterministic eviction; defaults to Date.now. */
  now?: () => number;
  /** Injected canonicalizer; defaults to realpathSync (no process spawn). */
  canonicalize?: (root: string,) => string;
}

interface Entry<T,> {
  key: InstanceKey;
  instance: T;
  refs: number;
  idleSinceMs: number | null;
}

export interface InstanceRegistry<T,> {
  /** Reuse the key's instance or create one; refuse before exceeding the cap. */
  acquire(params: AcquireParams,): Promise<AcquireResult<T>>;
  /** Evict idle entries past the TTL; returns the number disposed. */
  sweep(): Promise<number>;
  /** Number of live (not yet evicted) instances. */
  readonly liveCount: number;
}

const DEFAULT_MAX_INSTANCES = 2;
// Operator note (2026-12-04): local honkbox/llama-swap inference can exceed
// 60 s, so idle TTL must outlast a slow turn; the cap (default 2) still bounds
// idle cost. Change this constant only if measurements demand it.
const DEFAULT_IDLE_TTL_MS = 600_000;

function keyId(key: InstanceKey,): string {
  return jsonStringifyOr([
    key.canonicalRoot,
    key.head,
    key.toolchain,
    key.principal,
  ],);
}

/**
 * Build a fresh, empty registry.
 * @throws {RangeError} when the cap is not a positive integer or the TTL is not finite/non-negative
 */
export function createInstanceRegistry<T,>(options: RegistryOptions<T>,): InstanceRegistry<T> {
  const maxInstances = options.maxInstances ?? DEFAULT_MAX_INSTANCES;
  const idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
  if (!Number.isInteger(maxInstances,) || maxInstances < 1) {
    throw new RangeError("maxInstances must be a positive integer",);
  }

  if (!Number.isFinite(idleTtlMs,) || idleTtlMs < 0) {
    throw new RangeError("idleTtlMs must be a finite non-negative number",);
  }

  const now = options.now ?? Date.now;
  const canonicalize = options.canonicalize ?? ((root: string,) => realpathSync(root,));
  const entries = new Map<string, Entry<T>>();

  const leaseFor = (entry: Entry<T>,): InstanceLease<T> => {
    let released = false;
    return {
      key: entry.key,
      instance: entry.instance,
      dispose(): void {
        if (released) { return; }
        released = true;
        if (entry.refs === 0) { return; }
        entry.refs -= 1;
        if (entry.refs === 0) { entry.idleSinceMs = now(); }
      },
    };
  };

  const sweep = async (): Promise<number> => {
    let evicted = 0;
    for (const [id, entry,] of entries) {
      if (entry.refs !== 0 || entry.idleSinceMs === null) { continue; }
      if (now() - entry.idleSinceMs < idleTtlMs) { continue; }
      entries.delete(id,);
      evicted += 1;
      await options.dispose?.(entry.instance, entry.key,);
    }

    return evicted;
  };

  return {
    async acquire(params: AcquireParams,): Promise<AcquireResult<T>> {
      await sweep();
      let canonicalRoot: string;
      try {
        canonicalRoot = canonicalize(params.root,);
      } catch {
        return {
          ok: false,
          error: { code: "invalid_root", message: `cannot canonicalize root "${params.root}"`, },
        };
      }

      if (canonicalRoot === "") {
        return {
          ok: false,
          error: { code: "invalid_root", message: "canonical root is empty", },
        };
      }

      const key: InstanceKey = {
        canonicalRoot,
        head: params.head,
        toolchain: params.toolchain,
        principal: params.principal,
      };

      const id = keyId(key,);
      const existing = entries.get(id,);
      if (existing !== undefined) {
        existing.refs += 1;
        existing.idleSinceMs = null;
        return { ok: true, lease: leaseFor(existing,), };
      }

      if (entries.size >= maxInstances) {
        return {
          ok: false,
          error: {
            code: "capacity",
            message: `live instance cap ${maxInstances} reached; refusing key ${id}`,
          },
        };
      }

      const entry: Entry<T> = {
        key,
        instance: options.create(key,),
        refs: 1,
        idleSinceMs: null,
      };

      entries.set(id, entry,);
      return { ok: true, lease: leaseFor(entry,), };
    },
    sweep,
    get liveCount(): number {
      return entries.size;
    },
  };
}
