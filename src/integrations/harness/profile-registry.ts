// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ProfileRegistry — static `harness.acp.profiles[]` config + one-shot lazy
 * probe. Per profile it owns one adapter connection (created through the
 * injected {@link HarnessAdapterFactory}, so tests substitute a fake and
 * production gets the omp adapter) and probes it once: `enumerateModels()`
 * validates every tier's configured model id against the harness's
 * advertised list. Drift degrades the tier (warning, never a throw); a
 * failed probe marks the whole profile unhealthy.
 */

import type { AcpProfileConfig, } from "../../config/schema/harness";
import {
  HARNESS_DEFAULT_COOLDOWN_MS,
  HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES,
} from "../../config/sections/harness";
import { getChildLogger, } from "../../logger";
import { asError, } from "../../utils";
import {
  type HarnessAcpAdapter,
  type HarnessAdapterFactory,
} from "./adapter-types";
import type { HealthThresholds, } from "./profile-breaker";

/** Logger; null-safe — the harness must work before logger init. */
const log = (): ReturnType<typeof getChildLogger> => getChildLogger("harness-acp",);

/** Probe lifecycle per profile. */
type ProbeState = "unprobed" | "healthy" | "unhealthy";

/** A tier that survived (or was degraded by) the probe. */
export interface ProbedTier {
  tier: "good" | "fast";
  /** Configured model id (kept even when degraded, for error messages). */
  model: string;
  /** false when the configured id was absent from the advertised list. */
  advertised: boolean;
}

/** Result of probing one profile. */
export interface ProbeResult {
  profile: string;
  state: ProbeState;
  tiers: ProbedTier[];
  /** The model ids the harness advertised (empty when the probe failed). */
  models: string[];
  /** Error detail when state is `unhealthy`. */
  error?: string;
  /** Epoch ms of a successful live listing; absent when the probe failed. */
  probedAt?: number;
}

/** Registry options. */
export interface ProfileRegistryOptions {
  /** The `harness.acp` sub-config. */
  acp: { enabled: boolean; profiles: AcpProfileConfig[] };
  /** Adapter factory (omp in production, fake in tests). */
  factory: HarnessAdapterFactory;
  /** Default root for legacy `connection(profile)` callers; process cwd by default. */
  defaultRootFor?: (profile: string,) => string;
}

/** */
export class ProfileRegistry {
  private readonly profiles: AcpProfileConfig[];
  private readonly factory: HarnessAdapterFactory;
  /** (profile, root) → adapter, so one profile can serve several worktrees. */
  private readonly connections = new Map<string, HarnessAcpAdapter>();
  private readonly probed = new Map<string, ProbeResult>();
  private readonly pending = new Map<string, Promise<ProbeResult>>();
  private readonly keyProfiles = new Map<string, string>();
  private readonly defaultRootFor: (profile: string,) => string;

  /**
   * @param options - config + adapter factory
   */
  constructor(options: ProfileRegistryOptions,) {
    this.profiles = options.acp.profiles;
    this.factory = options.factory;
    this.defaultRootFor = options.defaultRootFor ?? (() => process.cwd());
  }

  /**
   * Composite key for one (profile, root) connection. Legacy callers omit
   * the root and get the default-root connection, unchanged.
   * @param name - profile name
   * @param root - explicit server-resolved root, or undefined for default
   * @returns the composite map key
   */
  private keyFor(name: string, root?: string,): string {
    return `${name}\u0000${root ?? this.defaultRootFor(name,)}`;
  }

  /**
   * Configured profile by name (regardless of probe state).
   * @param name - profile name
   */
  config(name: string,): AcpProfileConfig | undefined {
    return this.profiles.find((p,) => p.name === name);
  }

  /** All configured profile names, in preference order. */
  names(): string[] {
    return this.profiles.map((p,) => p.name);
  }

  /**
   * Breaker thresholds for a profile (config `health` or defaults).
   * @param name - profile name
   * @returns resolved thresholds.
   */
  healthThresholds(name: string,): HealthThresholds {
    const cfg = this.config(name,)?.health;
    return {
      maxConsecutiveFailures: cfg?.maxConsecutiveFailures ?? HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES,
      cooldownMs: cfg?.cooldownMs ?? HARNESS_DEFAULT_COOLDOWN_MS,
    };
  }

  /**
   * Probe a profile once (lazy, memoized): connect, enumerate advertised
   * models, validate tier ids. Concurrent callers share one probe.
   * @param name - profile name
   * @param root - server-resolved worktree root, or undefined for default
   * @returns the probe result; never throws.
   */
  ensureProbed(name: string, root?: string,): Promise<ProbeResult> {
    const key = this.keyFor(name, root,);
    const cached = this.probed.get(key,);
    if (cached) { return Promise.resolve(cached,); }
    const inFlight = this.pending.get(key,);
    if (inFlight) { return inFlight; }
    const promise = this.probe(name, root ?? this.defaultRootFor(name,), key,).finally(() => {
      this.pending.delete(key,);
    },);

    this.pending.set(key, promise,);
    return promise;
  }

  /**
   * The live adapter for a probed profile.
   * @param name - profile name
   * @param root - server-resolved worktree root, or undefined for default
   * @returns the adapter, or undefined when unprobed/unhealthy.
   */
  connection(name: string, root?: string,): HarnessAcpAdapter | undefined {
    return this.connections.get(this.keyFor(name, root,),);
  }

  /**
   * Close every probed connection, terminating the underlying child
   * processes. Idempotent; one throwing close never blocks the rest.
   * Shutdown path — keeps a mid-turn agent from surviving server exit.
   */
  closeAll(): void {
    for (const [key, adapter,] of this.connections) {
      try {
        adapter.close();
      } catch (error) {
        log()?.warn("harness profile close failed during shutdown", {
          profile: this.keyProfiles.get(key,) ?? key,
          error: asError(error,).message,
        },);
      }
    }

    this.connections.clear();
  }

  /**
   * Run the actual probe for one profile.
   * @param name - profile name
   * @param root - server-resolved root passed to the adapter factory
   * @param key - composite cache key
   * @returns memoized probe result.
   */
  private async probe(name: string, root: string, key: string,): Promise<ProbeResult> {
    const cfg = this.config(name,);
    if (!cfg) {
      return this.memoize(
        { profile: name, state: "unhealthy", tiers: [], models: [], error: "unknown profile", },
        key,
      );
    }

    try {
      const adapter = await this.factory(name, cfg.command, { cwd: root, },);
      const advertised = new Set(await adapter.enumerateModels(),);
      const tiers: ProbedTier[] = (Object.keys(cfg.tiers,) as Array<"good" | "fast">).map((tier,) => {
        const model = cfg.tiers[tier]?.model ?? "";
        const advertisedOk = advertised.has(model,);
        if (!advertisedOk) {
          log()?.warn(
            "harness profile tier model not advertised — tier degraded",
            { profile: name, tier, model, },
          );
        }

        return { tier, model, advertised: advertisedOk, };
      },);

      this.connections.set(key, adapter,);
      this.keyProfiles.set(key, name,);
      return this.memoize({
        profile: name,
        state: "healthy",
        tiers,
        models: [...advertised,],
        probedAt: Date.now(),
      }, key,);
    } catch (error) {
      log()?.warn("harness profile probe failed — marked unhealthy", {
        profile: name,
        error: asError(error,).message,
      },);

      return this.memoize({
        profile: name,
        state: "unhealthy",
        tiers: [],
        models: [],
        error: asError(error,).message,
      }, key,);
    }
  }

  /**
   * Cache a probe result.
   * @param result - the finished probe
   * @param key - composite cache key
   * @returns the same result, for tail-call ergonomics.
   */
  private memoize(result: ProbeResult, key: string,): ProbeResult {
    this.probed.set(key, result,);
    return result;
  }
}
