// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Composition-time builder: turn the already-spawned external server
 * instances into a ready per-instance backend coordinator.
 *
 * honkbox is always registered as its own admission owner and is never
 * admitted or released locally. Every llama-swap / llama.cpp instance gets a
 * distinct entry and a distinct local GPU slot. sd.cpp / comfyui are outside
 * this seam and are ignored. Pure and deterministic — safe to rebuild.
 */
import {
  type AdmissionLease,
  type SharedAdmissionBudget,
  sharedAdmissionBudget,
} from "../integrations/harness/shared-admission-budget";
import type { HonkboxAdmissionDecision, } from "../integrations/honkbox/capabilities";
import type { ServerInstance, } from "../services/server-external-manager/types";
import {
  type BackendDecision,
  type BackendInstanceSpec,
  type BackendKind,
  createMultiBackendCoordinator,
  type MultiBackendCoordinator,
} from "./multi-backend-instances";

/** A ready coordinator plus the named outcomes produced while composing it. */
export interface ComposedMultiBackend extends MultiBackendCoordinator {
  /** Decisions in composition order — admitted, deferred or owner_conflict. */
  compositionDecisions(): readonly BackendDecision[];
}

/** Shared admission knobs for composition. */
export interface ComposeMultiBackendOptions {
  /** Named shared ceiling; defaults to the process-wide budget. */
  budget?: SharedAdmissionBudget;
}

/**
 * @param type - external manager instance discriminator
 * @returns the matching backend kind, or undefined for out-of-scope servers
 */
function backendKind(type: ServerInstance["type"],): BackendKind | undefined {
  switch (type) {
    case "honkbox":
      return "honkbox";
    case "llama-swap":
      return "llama-swap";
    case "llama-cpp":
      return "llama.cpp";
    default:
      return undefined;
  }
}

/**
 * @param instance - spawned server instance
 * @param kind - in-scope backend kind
 * @returns the coordinator spec derived from the instance and its launch config
 */
function specFor(instance: ServerInstance, kind: BackendKind,): BackendInstanceSpec {
  const launch = instance.launch;
  let modelIds: string[] = [];
  let apiKey: string | undefined;

  if (launch?.kind === "llama-cpp") {
    const alias = launch.opts.alias;
    const path = launch.opts.modelPath;
    modelIds = alias ? [alias,] : [path.split(/[\\/]/u,).pop() ?? path,];
  } else if (launch?.kind === "honkbox") {
    // Honkbox has no single configured model alias; discovery seeding owns
    // the model list, so the honkbox spec carries no model ids here.
    apiKey = launch.opts.apiKey;
  }

  return {
    id: `${kind}:${instance.port}`,
    kind,
    baseUrl: `http://127.0.0.1:${instance.port}`,
    modelIds,
    owner: kind === "honkbox" ? "honkbox" : "loop-lore",
    apiKey,
  };
}

/**
 * Build a coordinator from live server instances.
 * @param instances - external manager's instance list (may be empty)
 * @param honkboxAdmission - optional honkbox ledger decision; a signal that
 * claims local ownership is reported as `owner_conflict`, never obeyed
 * @param options - optional shared admission budget (defaults process-wide)
 * @returns a ready coordinator and the named decisions it was built with
 */
export function buildMultiBackendCoordinator(
  instances: readonly ServerInstance[],
  honkboxAdmission?: HonkboxAdmissionDecision,
  options: ComposeMultiBackendOptions = {},
): ComposedMultiBackend {
  const coordinator = createMultiBackendCoordinator();
  const budget = options.budget ?? sharedAdmissionBudget();
  const leases = new Map<string, AdmissionLease>();
  const decisions: BackendDecision[] = [];
  let sawHonkbox = false;

  for (const instance of instances) {
    const kind = backendKind(instance.type,);
    if (kind === undefined) {
      continue;
    }

    const spec = specFor(instance, kind,);
    if (!coordinator.register(spec,).ok) {
      // Duplicate `${kind}:${port}`: never overwrite an existing owner/slot.
      continue;
    }

    if (kind === "honkbox") {
      sawHonkbox = true;
      // hint: Logic changed on both sides. Requires understanding intent of each change.
      if (honkboxAdmission && (honkboxAdmission.owner !== "honkbox" || !honkboxAdmission.localAdmissionDenied)) {
        decisions.push({
          kind: "owner_conflict",
          instanceId: spec.id,
          expected: "honkbox",
          observed: honkboxAdmission.owner,
        },);
      }

      // honkbox's ledger owns this instance; the local attempt is named, not silent.
      const lease = budget.tryAcquire();
      if (!lease) {
        decisions.push({ kind: "deferred", instanceId: spec.id, reason: "slot_claimed", },);
        continue;
      }

      const decision = coordinator.admit(spec.id, "honkbox",);
      if (decision.kind === "admitted") { leases.set(spec.id, lease,); }
      else { lease.release(); }

      decisions.push(decision,);
      continue;
    }

    // honkbox's ledger owns GPU admission for this box: a local candidate
    // must not take a local slot, or the same workload is admitted twice.
    if (honkboxAdmission?.localAdmissionDenied) {
      decisions.push({ kind: "deferred", instanceId: spec.id, reason: "local_admission_denied", },);
      continue;
    }

    const lease = budget.tryAcquire();
    if (!lease) {
      decisions.push({ kind: "deferred", instanceId: spec.id, reason: "slot_claimed", },);
      continue;
    }

    const decision = coordinator.admit(spec.id,);
    if (decision.kind === "admitted") { leases.set(spec.id, lease,); }
    else { lease.release(); }

    decisions.push(decision,);
  }

  if (honkboxAdmission && !sawHonkbox) {
    decisions.push({ kind: "deferred", instanceId: "honkbox", reason: "unregistered", },);
  }

  const release = coordinator.release.bind(coordinator,);
  return Object.assign(coordinator, {
    compositionDecisions: () => [...decisions,],
    release: (instanceId: string,) => {
      const decision = release(instanceId,);
      if (decision.kind === "released") {
        leases.get(instanceId,)?.release();
        leases.delete(instanceId,);
      }

      return decision;
    },
  },);
}
