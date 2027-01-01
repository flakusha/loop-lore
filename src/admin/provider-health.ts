// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Provider Health Cache
 *
 * Manages provider health status and model discovery.
 * Provides rescan capability and cached health results.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getProvider, listProviders, } from "../generation/providers/registry";
import type { ModelInfo, } from "../generation/providers/types";
import { getChildLogger, } from "../logger";
import { upsertModelCapabilities, } from "./model-capabilities";

/** Catalog kinds that can serve chat completions. */
const CHAT_CAPABLE_BY_KIND: Record<string, true> = { llm: true, };

/**
 * Whether a model listing carries at least one LLM-capable entry.
 *
 * Honkbox-style catalogs report a per-entry `kind` (llm, sd, controlnet, …)
 * through the advisory `raw` passthrough. Entries without a reported kind
 * (e.g. plain OpenAI /v1/models listings) are assumed LLM-capable: the
 * filter only fails a listing that positively reports non-LLM kinds, so a
 * non-honkbox provider behaves exactly as before. An empty listing carries
 * no kind signal at all (and an absent listing ditto) and is also treated
 * as capable (connectivity is the separate `status` signal).
 * @param models - Discovered model entries for one provider.
 * @returns True when the listing can back chat readiness.
 */
export function hasLlmCapableModel(models: ModelInfo[] | undefined,): boolean {
  if (!models || models.length === 0) { return true; }
  return models.some((m,) => {
    const kind = m.raw?.kind;
    return typeof kind !== "string" || CHAT_CAPABLE_BY_KIND[kind.toLowerCase()] === true;
  },);
}

/** Health status for a single provider. */
export interface ProviderHealthStatus {
  name: string;
  label: string;
  status: "healthy" | "unreachable" | "error";
  models: ModelInfo[];
  latencyMs?: number;
  lastChecked: string;
  error?: string;
  diagnostic?: ProviderDiagnostic;
}

/** Structured diagnostic kind for one provider scan entry. */
export type ProviderDiagnosticKind =
  | "ok"
  | "missing-binary"
  | "wrong-arch"
  | "load-timeout"
  | "unreachable"
  | "unknown";

/**
 * Naming-only diagnostic verdict. Carries no upstream error text (the
 * shared health cache is read by surfaces that must not leak it) and
 * never spawns or substitutes anything.
 */
export interface ProviderDiagnostic {
  kind: ProviderDiagnosticKind;
  /** Configured fallback provider name, when the caller supplied one. */
  suggestedFallback?: string;
}

// Error-string signals, matched against the lowercased scan error.
// Wrong-arch is box-local in the same sense as the llmfit hardware
// fingerprint (llmfit-fit.ts): a binary from the wrong architecture or
// lacking the box CPU feature class (e.g. AVX) cannot load here.
const WRONG_ARCH_PATTERNS = [
  /exec format error/,
  /enoexec/,
  /invalid elf/,
  /cannot execute binary file/,
  /wrong architecture/,
  /illegal instruction/,
  /sigill/,
  /avx/,
];

const MISSING_BINARY_PATTERNS = [
  /enoent/,
  /no such file or directory/,
  /command not found/,
  /failed to spawn/,
  /spawn[^\n]*not found/,
  /binary not found/,
  /executable not found/,
  /not recognized as an internal/,
  /cannot find the file/,
];

const LOAD_TIMEOUT_PATTERNS = [/timed out/, /timeout/, /etimedout/, /deadline exceeded/,];
const UNREACHABLE_PATTERNS = [
  /econnrefused/,
  /connection refused/,
  /fetch failed/,
  /unreachable/,
  /econnreset/,
  /socket hang up/,
  /network/,
];

/**
 * Classify one scan entry into a structured diagnostic verdict.
 * Pure: no I/O, no spawning, no substitution — `suggestedFallback` only
 * names a configured fallback the caller supplied.
 * @param input - scan signals for one provider (status + error text)
 * @param fallbacks - configured fallback provider per provider name
 * @returns the diagnostic verdict
 */
export function classifyProviderDiagnostic(
  input: { name?: string; status?: ProviderHealthStatus["status"]; error?: string },
  fallbacks?: Readonly<Record<string, string>>,
): ProviderDiagnostic {
  const suggested = input.name ? fallbacks?.[input.name] : undefined;
  const verdict = (kind: ProviderDiagnosticKind,): ProviderDiagnostic => ({
    kind,
    ...(kind !== "ok" && suggested && suggested !== input.name ? { suggestedFallback: suggested, } : {}),
  });

  if (input.status === "healthy") { return verdict("ok",); }
  const error = (input.error ?? "").toLowerCase();
  if (WRONG_ARCH_PATTERNS.some((p,) => p.test(error,))) { return verdict("wrong-arch",); }
  if (MISSING_BINARY_PATTERNS.some((p,) => p.test(error,))) { return verdict("missing-binary",); }
  if (LOAD_TIMEOUT_PATTERNS.some((p,) => p.test(error,))) { return verdict("load-timeout",); }
  if (input.status === "unreachable" || UNREACHABLE_PATTERNS.some((p,) => p.test(error,))) {
    return verdict("unreachable",);
  }

  return verdict("unknown",);
}

const state = { cache: [] as ProviderHealthStatus[], };

/**
 * Scan all registered providers for health and model discovery.
 * Returns updated health cache. When db is provided, auto-populates
 * the model capabilities registry with discovered models.
 * @param db - Optional database instance for capabilities sync.
 * @param options - Optional naming-only fallback map for diagnostics.
 * @returns Updated health cache.
 */
export async function scanAllProviders(
  db?: Kysely<DB>,
  options?: { fallbacks?: Readonly<Record<string, string>> },
): Promise<ProviderHealthStatus[]> {
  const providers = listProviders();
  getChildLogger("provider-health",)?.info("Scanning providers", { count: providers.length, },);

  const promises: Promise<ProviderHealthStatus>[] = [];
  for (const p of providers) {
    promises.push((async () => {
      const provider = getProvider(p.name,);
      if (!provider) {
        return {
          name: p.name,
          label: p.capabilities.label,
          status: "error" as const,
          models: [],
          lastChecked: new Date().toISOString(),
          error: "Provider not found in registry",
        };
      }

      const [health, models,] = await Promise.allSettled([provider.healthCheck(), provider.listModels(),],);

      const healthResult = health.status === "fulfilled" ? health.value : null;
      const modelsResult = models.status === "fulfilled" ? models.value : [];

      return {
        name: p.name,
        label: p.capabilities.label,
        status: healthResult?.status === "ok" ? ("healthy" as const) : ("unreachable" as const),
        models: modelsResult,
        latencyMs: healthResult?.latencyMs,
        lastChecked: new Date().toISOString(),
        error: healthResult?.error ?? (health.status === "rejected" ? String(health.reason,) : undefined),
      };
    })(),);
  }

  const results = await Promise.allSettled(promises,);

  const updated: ProviderHealthStatus[] = [];
  for (const [i, r,] of results.entries()) {
    if (r.status === "fulfilled") {
      updated.push(r.value,);
    } else {
      updated.push({
        name: providers[i]!.name,
        label: providers[i]!.capabilities.label,
        status: "error",
        models: [],
        lastChecked: new Date().toISOString(),
        error: r.reason instanceof Error ? r.reason.message : "Unknown error",
      },);
    }
  }

  for (const p of updated) {
    p.diagnostic = classifyProviderDiagnostic(p, options?.fallbacks,);
  }

  state.cache = updated;

  // Auto-populate model capabilities registry
  if (db) {
    for (const p of updated) {
      if (p.status === "healthy" && p.models.length > 0) {
        try {
          await upsertModelCapabilities(db, p.name, p.models,);
        } catch (error) {
          getChildLogger("provider-health",)?.warn("Failed to upsert model capabilities", {
            provider: p.name,
            error: error instanceof Error ? error.message : String(error,),
          },);
        }
      }
    }
  }

  let healthy = 0;
  for (const p of updated) { if (p.status === "healthy") { healthy++; } }
  const failed = updated.length - healthy;
  if (failed > 0) {
    getChildLogger("provider-health",)?.warn("Some providers unreachable", {
      healthy,
      failed,
      failedProviders: updated.filter((p,) => p.status !== "healthy").map((p,) => p.name),
    },);
  } else {
    getChildLogger("provider-health",)?.info("All providers healthy", { count: healthy, },);
  }

  return updated;
}

/**
 * Get cached health status (without re-scanning).
 * @returns Cached health status list.
 */
export function getHealthCache(): ProviderHealthStatus[] {
  return state.cache;
}

/**
 * Reset the provider health cache to empty.
 * Primarily for test isolation between test cases.
 * @returns {void}
 */
export function resetHealthCache(): void {
  state.cache = [];
}

/**
 * Get health for a single provider by name.
 * @param name - Provider name.
 * @returns Health status or undefined if not found.
 */
export function getProviderHealth(name: string,): ProviderHealthStatus | undefined {
  for (const p of state.cache) {
    if (p.name === name) { return p; }
  }

  return undefined;
}

/**
 * Check if any providers are unhealthy.
 * @returns True if any provider is not healthy.
 */
export function hasUnhealthyProviders(): boolean {
  for (const p of state.cache) {
    if (p.status !== "healthy") { return true; }
  }

  return false;
}

/**
 * Get list of unhealthy provider names.
 * @returns Names of unhealthy providers.
 */
export function getUnhealthyProviders(): string[] {
  const result: string[] = [];
  for (const p of state.cache) {
    if (p.status !== "healthy") { result.push(p.name,); }
  }

  return result;
}

/**
 * Serialize a provider health status for API responses.
 * @param p - Provider health status.
 * @returns Summary object for API.
 */
export function providerToSummary(p: ProviderHealthStatus,) {
  return {
    name: p.name,
    label: p.label,
    status: p.status,
    modelCount: p.models.length,
    latencyMs: p.latencyMs,
    error: p.error,
    diagnostic: p.diagnostic,
  };
}

/**
 * Watchdog row for the permission-gated admin surface only.
 *
 * Deliberately separate from `state.cache`: the shared health cache is read by
 * anonymous `GET /api/health`, which must carry no upstream detail. This row
 * carries no reason/crash text and never touches that cache.
 */
export interface WatchdogHealthStatus {
  name: "watchdog";
  status: "healthy" | "degraded" | "unhealthy" | "unknown";
  lastDecision: string | null;
  lastEventAgeMs: number | null;
}

const WATCHDOG_STATUS_BY_DECISION: Record<string, WatchdogHealthStatus["status"]> = {
  wait: "healthy",
  restart: "degraded",
  kill: "unhealthy",
  stop: "unhealthy",
};

/**
 * Read the newest watchdog transition for the admin providers view.
 * @param db - instance DB with the watchdog_events table applied
 * @returns the row, or null when the supervisor has logged nothing yet
 */
export async function getWatchdogHealth(db: Kysely<DB>,): Promise<WatchdogHealthStatus | null> {
  const newest = await db.selectFrom("watchdog_events",)
    .select(["decision_kind", "at_ms",],)
    .orderBy("at_ms", "desc",)
    .orderBy("id", "desc",)
    .executeTakeFirst();

  if (!newest) { return null; }

  return {
    name: "watchdog",
    status: WATCHDOG_STATUS_BY_DECISION[newest.decision_kind] ?? "unknown",
    lastDecision: newest.decision_kind,
    lastEventAgeMs: Math.max(0, Date.now() - newest.at_ms,),
  };
}
