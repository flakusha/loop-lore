// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Image-edit provider selection for chat commands.
 *
 * The shipped `imageOps` capability gate is the only policy input. No new
 * honkbox capability key is introduced: a probe without `imageOps` (or with no
 * `HONKBOX_BASE_URL` configured at all) leaves the ComfyUI action path alone.
 */

/** Named error for a honkbox edit run whose probe is absent or unreachable. */
import type { Kysely, } from "kysely";
import type { Config, } from "../../../../src/config/schema";
import type { DB, } from "../../../../src/db/schema";
import {
  getHonkboxCapabilities,
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
} from "../../../../src/integrations/honkbox";
import {
  type HonkboxEndpoint,
  resolveHonkboxEndpoint,
} from "../../../../src/integrations/honkbox/endpoint";
import {
  HonkboxEditProvider,
} from "./providers/honkbox-provider";
import type { ImageEditProvider, WorkflowTemplate, } from "./types";

export const HONKBOX_EDIT_CAPABILITY_UNAVAILABLE =
  "Honkbox image edits unavailable: capability probe is absent or unreachable";

/** Named error for a honkbox that does not advertise image edits. */
export const HONKBOX_EDIT_CAPABILITY_UNSUPPORTED =
  "Honkbox image edits unsupported: imageOps capability is not advertised";

/**
 * HTTP gate for an explicitly requested honkbox edit. Unlike
 * {@link shouldUseHonkbox}, template compatibility is irrelevant here: the
 * caller named the backend, so only the shipped `imageOps` gate decides.
 * @param probe - the cached or fresh honkbox probe
 * @returns whether the run is allowed, or why it must be refused
 */
export function honkboxEditCapabilityGate(
  probe: HonkboxProbeResult | undefined,
): "allowed" | "unavailable" | "unsupported" {
  if (!probe?.ok) { return "unavailable"; }
  return isHonkboxFeatureEnabled(probe, "imageOps",) ? "allowed" : "unsupported";
}

/** @param template - the resolved image-edit template
 * @returns whether the template can be rendered by honkbox's edits route
 */
export function isHonkboxEditCompatible(template: WorkflowTemplate,): boolean {
  return template.backends.includes("comfyui",) &&
    (template.category === "img2img" || template.category === "inpaint") &&
    template.parameters.some((p,) => p.type === "image");
}

/** @param probe - cached probe outcome, if any
 * @param template - resolved image-edit template
 * @returns true only when the shipped gate and the template both allow honkbox
 */
export function shouldUseHonkbox(
  probe: HonkboxProbeResult | undefined,
  template: WorkflowTemplate,
): boolean {
  return isHonkboxFeatureEnabled(probe, "imageOps",) && isHonkboxEditCompatible(template,);
}

/** Env-only honkbox endpoint (the resolver fallback). */
function envHonkboxEndpoint(): HonkboxEndpoint | undefined {
  const baseUrl = process.env.HONKBOX_BASE_URL;
  if (!baseUrl) { return undefined; }
  return { baseUrl, apiKey: process.env.HONKBOX_API_KEY, };
}

/**
 * Resolve the honkbox endpoint for image edits: file config first (then the
 * stored provider) via `resolveHonkboxEndpoint` when config + database are
 * supplied, env as fallback. Env-only deployments are unchanged.
 * @param opts - optional config + database for the shared resolver
 * @returns the resolved endpoint, or undefined when none is configured
 */
export async function honkboxEndpointForImgEdit(
  opts?: { readonly config: Config; readonly database: Kysely<DB> },
): Promise<HonkboxEndpoint | undefined> {
  if (opts) {
    const resolved = await resolveHonkboxEndpoint(opts,);
    if (resolved) { return resolved; }
  }

  return envHonkboxEndpoint();
}

/** @param opts - optional config + database for the shared endpoint resolver
 * @returns the cached probe for the configured honkbox, or undefined when unconfigured
 */
export async function honkboxProbeForImgEdit(
  opts?: { readonly config: Config; readonly database: Kysely<DB> },
): Promise<HonkboxProbeResult | undefined> {
  const endpoint = await honkboxEndpointForImgEdit(opts,);
  if (!endpoint) { return undefined; }
  return await getHonkboxCapabilities(endpoint,);
}

/** @param probe - the probe used by {@link shouldUseHonkbox}
 * @param endpoint - resolved endpoint; omitted keeps the env fallback
 * @returns a honkbox edit provider pointed at the configured endpoint
 */
export function createHonkboxEditProvider(
  probe: HonkboxProbeResult | undefined,
  endpoint?: HonkboxEndpoint,
): ImageEditProvider {
  const resolved = endpoint ?? envHonkboxEndpoint();
  return new HonkboxEditProvider({
    baseUrl: resolved?.baseUrl ?? "",
    apiKey: resolved?.apiKey,
    probe,
  },);
}
