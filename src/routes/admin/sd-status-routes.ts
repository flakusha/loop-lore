// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared discovery-sweep routes for the sd.cpp-family image engines
 * (ComfyUI, sd.cpp). Both sweep the same candidates — stored setups,
 * then config-file providers, then the auto-started instance — probe
 * each against its native endpoint and report the outcome, differing
 * only in the probe, the auto-start candidate, the response entry
 * fields and the schemas, so the sweep shape lives here once and each
 * provider file supplies its configuration.
 */
import type { TSchema, } from "@sinclair/typebox";
import { Elysia, } from "elysia";
import { getConfigValue, } from "../../admin/config";
import { normalizeProviderBaseUrl, } from "../../generation/image-engine/auto-start-providers";
import { sdServerAuthHeaders, } from "../../generation/image-engine/sd-server-jobs";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, requirePermissionUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/** One sd.cpp-family instance to probe in the discovery sweep. */
export interface SdStatusCandidate {
  /** Instance name. */
  readonly name: string;
  readonly baseUrl: string;
  /** Where the candidate came from. */
  readonly source: "config" | "stored" | "auto-start";
  /** Whether the generation failover path dispatches to this instance. */
  readonly dispatching: boolean;
  /** Optional auth headers for the probe (never echoed back). */
  readonly headers?: Record<string, string>;
}

/** The probe outcome fields the sweep branches on. */
interface SdStatusProbeLike {
  reachable: boolean;
  reason?: string;
  detail?: string;
  httpStatus?: number;
  latencyMs?: number;
}

/** A stored setup descriptor (both providers share the shape). */
interface StoredSetupLike {
  name: string;
  baseUrl: string;
}

/** Auto-start row shown in the sweep; `providerName` is the name materialized on dispatch. */
export interface SdStatusAutoStartCandidate {
  /** Row name in the sweep response. */
  name: string;
  baseUrl: string;
  /** Stable dispatch provider name; defaults to `name` when omitted. */
  providerName?: string;
}

/** Per-provider configuration for {@link sdStatusDiscoveryRoutes}. */
export interface SdStatusRouteConfig {
  /** Elysia plugin name. */
  pluginName: string;
  /** URL segment under `/admin/sd-status/`. */
  segment: string;
  /** Config-file `apiFamily` value whose providers join the sweep. */
  apiFamily: string;
  /** Probe deadline forwarded to the provider probe. */
  probeTimeoutMs: number;
  /** Native reachability probe for the provider. */
  probe: (
    opts: { baseUrl: string; timeoutMs: number; headers?: Record<string, string> },
  ) => Promise<SdStatusProbeLike>;
  /** Stored setups for the provider. */
  listSetups: (db: AdminRouteOpts["database"],) => Promise<StoredSetupLike[]>;
  /** Config key holding the sealed API key for a stored setup name. */
  secretKey: (name: string,) => string;
  /** Whether the auto-start candidate is deduplicated by URL (sd.cpp) rather than by name (ComfyUI). */
  dedupeAutoStartByUrl: boolean;
  /** The auto-started candidate, when configured and enabled. */
  autoStart: (opts: AdminRouteOpts,) => SdStatusAutoStartCandidate | undefined;
  /** Extra entry fields for every candidate (e.g. ComfyUI auto-start lifecycle state). */
  extraFields: (candidate: SdStatusCandidate,) => Record<string, unknown>;
  /** Entry fields carried only by a reachable probe (devices/models, versions). */
  reachableFields: (probe: SdStatusProbeLike,) => Record<string, unknown>;
  /** Optional post-processing of sweep entries before responding (e.g. fit attachment). Must never throw. */
  attachEntries?: (providers: Record<string, unknown>[], opts: AdminRouteOpts,) => Promise<void>;
  /** TypeBox response schema for the sweep endpoint. */
  responseSchema: TSchema;
  /** OpenAPI summary for the sweep endpoint. */
  summary: string;
  /** OpenAPI description for the sweep endpoint. */
  description: string;
}

/**
 * Collect every candidate to probe for one provider: stored setups
 * first (they override same-name config providers on the dispatch
 * path), then config-file providers whose names the stored rows do
 * not already cover, then the auto-started instance.
 * @param cfg - per-provider configuration
 * @param opts - admin route options (config snapshot + database)
 * @returns the deduplicated candidate list
 */
async function discoveryCandidates(
  cfg: SdStatusRouteConfig,
  opts: AdminRouteOpts,
): Promise<SdStatusCandidate[]> {
  const configured = opts.config.generation?.providers?.sd ?? [];
  const stored = await cfg.listSetups(opts.database,);
  const configNames = new Set(configured.map((provider,) => provider.name),);
  const seenNames = new Set<string>();
  const seenUrls = new Set<string>();
  const candidates: SdStatusCandidate[] = [];

  for (const descriptor of stored) {
    const sealed = await getConfigValue(opts.database, cfg.secretKey(descriptor.name,),);
    candidates.push({
      name: descriptor.name,
      baseUrl: descriptor.baseUrl,
      source: "stored",
      // A stored setup sharing a config-file name replaces that provider on
      // the dispatch path — the stored row is what serves generation.
      dispatching: configNames.has(descriptor.name,),
      headers: sealed ? sdServerAuthHeaders(sealed,) : undefined,
    },);

    seenNames.add(descriptor.name,);
    seenUrls.add(normalizeProviderBaseUrl(descriptor.baseUrl,),);
  }

  for (const provider of configured) {
    if (provider.apiFamily !== cfg.apiFamily || seenNames.has(provider.name,)) { continue; }
    candidates.push({
      name: provider.name,
      baseUrl: provider.baseUrl,
      source: "config",
      dispatching: true,
      headers: sdServerAuthHeaders(provider.apiKey,),
    },);

    seenNames.add(provider.name,);
    seenUrls.add(normalizeProviderBaseUrl(provider.baseUrl,),);
  }

  const autoStart = cfg.autoStart(opts,);
  if (autoStart) {
    const autoStartUrl = normalizeProviderBaseUrl(autoStart.baseUrl,);
    const covered = cfg.dedupeAutoStartByUrl
      ? seenUrls.has(autoStartUrl,)
      : seenNames.has(autoStart.name,);

    if (!covered) {
      // The dispatch path appends an auto-start provider when enabled and no
      // configured/stored provider shadows it by name or normalized URL.
      const dispatchName = autoStart.providerName ?? autoStart.name;
      const shadowed = stored.some((descriptor,) =>
        descriptor.name === dispatchName || normalizeProviderBaseUrl(descriptor.baseUrl,) === autoStartUrl
      ) || configured.some((provider,) =>
        provider.name === dispatchName || normalizeProviderBaseUrl(provider.baseUrl,) === autoStartUrl
      );

      candidates.push({
        name: autoStart.name,
        baseUrl: autoStart.baseUrl,
        source: "auto-start",
        dispatching: !shadowed,
      },);
    }
  }

  return candidates;
}

/**
 * Map a probe outcome onto its discovery response entry.
 * @param cfg - per-provider configuration
 * @param candidate - the probed candidate
 * @param probe - the probe outcome
 * @returns the response entry (never carries key material)
 */
function probeToEntry(
  cfg: SdStatusRouteConfig,
  candidate: SdStatusCandidate,
  probe: SdStatusProbeLike,
): Record<string, unknown> {
  const base = {
    name: candidate.name,
    baseUrl: candidate.baseUrl,
    source: candidate.source,
    dispatching: candidate.dispatching,
    reachable: probe.reachable,
  };

  const extra = cfg.extraFields(candidate,);

  if (!probe.reachable) {
    return {
      ...base,
      ...extra,
      reason: probe.reason,
      detail: probe.detail,
      ...(probe.httpStatus !== undefined ? { httpStatus: probe.httpStatus, } : {}),
    };
  }

  return {
    ...base,
    ...extra,
    latencyMs: probe.latencyMs,
    ...cfg.reachableFields(probe,),
  };
}

/**
 * Build the discovery-sweep route for one sd.cpp-family provider.
 * @param args - admin route options, route prefix and per-provider configuration
 * @returns Elysia plugin with the discovery sweep endpoint
 */
export function sdStatusDiscoveryRoutes(
  { cfg, opts, prefix, }: { cfg: SdStatusRouteConfig; opts: AdminRouteOpts; prefix: string },
) {
  return (
    new Elysia({ name: cfg.pluginName, },)
      .get(`${prefix}/admin/sd-status/${cfg.segment}`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const candidates = await discoveryCandidates(cfg, opts,);
        const providers = (
          await Promise.allSettled(
            Array.from(candidates, async (candidate,) => ({
              candidate,
              probe: await cfg.probe({
                baseUrl: candidate.baseUrl,
                timeoutMs: cfg.probeTimeoutMs,
                ...(candidate.headers ? { headers: candidate.headers, } : {}),
              },),
            }),),
          )
        ).map((entry,) => {
          // The provider probe never rejects — the placeholder keeps the response shape.
          if (entry.status !== "fulfilled") {
            return {
              name: "unknown",
              baseUrl: "",
              source: "config" as const,
              dispatching: false,
              reachable: false,
              reason: "unreachable" as const,
              detail: String(entry.reason,),
            };
          }

          return probeToEntry(cfg, entry.value.candidate, entry.value.probe,);
        },);

        if (cfg.attachEntries) {
          await cfg.attachEntries(providers as Record<string, unknown>[], opts,);
        }

        return jsonResponse({ probedAt: new Date().toISOString(), providers, },);
      }, {
        detail: {
          summary: cfg.summary,
          description: cfg.description,
          tags: ["Admin", "Providers",],
        },
        response: {
          200: cfg.responseSchema,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
