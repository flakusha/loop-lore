// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Matting — honkbox provider.
 *
 * Mints the cut-out through honkbox's bounded CPU image-op route
 * (`POST /v1/image-ops`, the `"matting"` command): PNG in, RGBA PNG out.
 *
 * Wire contract (honkbox `crates/api-types/src/lib.rs`): the request is
 * `ImageOpRequest` — `{ command, inputs, client, request_id }`, rejected on
 * unknown fields, so only those are sent. An input is `ImageOpInput::DataUri`
 * → `{ "data_uri": "data:image/png;base64,…" }`; the reply is
 * `ImageOpResponse` → `outputs[0].b64_json` (one output per input, in order).
 * `request_id` is the server-side idempotency key.
 *
 * Capability and admission come from the shared honkbox helpers
 * (`getHonkboxCapabilities`, `isHonkboxFeatureEnabled`,
 * `honkboxAdmissionDecision`) — this module never opens a second probe path.
 */
import { randomUUID, } from "node:crypto";
import sharp from "sharp";
import {
  assertNoDoubleGpuAdmission,
  getHonkboxCapabilities,
  honkboxAdmissionDecision,
  isHonkboxFeatureEnabled,
} from "../../integrations/honkbox/capabilities";
import { honkboxChatBaseUrl, } from "../../integrations/honkbox/provider-config";
import { getChildLogger, } from "../../logger";
import { proxyForUrl, safeFetch, safeJsonStringify, } from "../../utils";
import { safeFromUint8Array, } from "../../utils/safe-buffer";
import { looksLikePng, } from "./providers";
import type { MattingProvider, } from "./types";

/** Options for {@link createHonkboxMattingProvider}. */
export interface HonkboxMattingProviderOptions {
  /** Honkbox base URL, with or without a trailing `/v1`. */
  readonly baseUrl: string;
  /** Optional bearer credential. */
  readonly apiKey?: string;
  /** Request timeout in ms (default 120000). */
  readonly timeoutMs?: number;
  /** True when the caller already holds a loop-lore scheduler slot. The
   * image-op route is CPU-side, so it holds none by default. */
  readonly localAdmission?: boolean;
}

/** Cap on the image-ops response body: a base64 RGBA PNG of a 4k cut-out
 * (3840x2160x4 bytes raw, ~44 MB base64 — models like MiniMax H3 need 4k
 * at minimum) fits, so 64 MB leaves headroom without accepting an
 * unbounded body. Matches DEFAULT_HONKBOX_ARTIFACT_MAX_BYTES. */
const MAX_IMAGE_OPS_RESPONSE_BYTES = 64 * 1024 * 1024;

/**
 * Probe the honkbox instance and assert it can serve matting.
 * @param baseUrl - the `/v1`-inclusive honkbox base URL
 * @param apiKey - optional bearer credential
 * @param localAdmission - whether the caller holds a loop-lore scheduler slot
 * @throws {Error} when honkbox is unreachable, degraded or lacks the sidecar
 * @returns {void}
 */
async function assertHonkboxMattingReady(
  baseUrl: string,
  apiKey: string | undefined,
  localAdmission: boolean,
): Promise<void> {
  const probe = await getHonkboxCapabilities({ baseUrl, ...(apiKey ? { apiKey, } : {}), },);
  if (!probe.ok) {
    throw new Error(`honkbox capabilities unavailable: ${probe.reason} — ${probe.detail}`,);
  }

  if (!probe.supported) {
    throw new Error(`honkbox contract degraded: ${probe.warning ?? "unsupported api_version"}`,);
  }

  if (!isHonkboxFeatureEnabled(probe, "imageOps",)) {
    throw new Error("honkbox does not advertise the image-ops capability",);
  }

  if (probe.capabilities.imageOps?.mattingAvailable !== true) {
    throw new Error("honkbox matting sidecar is unavailable",);
  }

  // CPU-side image-ops holds no loop-lore slot unless the caller says it does;
  // callers inside a generation flow must pass localAdmission: true.
  assertNoDoubleGpuAdmission(honkboxAdmissionDecision(probe.capabilities,), localAdmission,);
}

/**
 * Build the honkbox matting provider.
 * @param opts - endpoint, credential and timeout
 * @returns a provider that mints the cut-out through `/v1/image-ops`
 */
export function createHonkboxMattingProvider(
  opts: HonkboxMattingProviderOptions,
): MattingProvider {
  const baseUrl = honkboxChatBaseUrl(opts.baseUrl,);
  const url = `${baseUrl}/image-ops`;

  return {
    name: "honkbox",
    /**
     * @param buffer - the source image bytes
     * @throws {Error} when honkbox cannot serve matting or returns a non-PNG payload
     * @returns the RGBA PNG cut-out
     */
    async removeBackground(buffer: Buffer,): Promise<Buffer> {
      await assertHonkboxMattingReady(baseUrl, opts.apiKey, opts.localAdmission ?? false,);

      const png = looksLikePng(buffer,) ? buffer : await sharp(buffer,).png().toBuffer();

      const body = safeJsonStringify({
        command: "matting",
        inputs: [{ data_uri: `data:image/png;base64,${png.toString("base64",)}`, },],
        client: "loop-lore-matting",
        request_id: randomUUID(),
      },);

      const result = await safeFetch<{ outputs?: Array<{ b64_json?: string }> }>(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : {}),
        },
        body: body.ok ? body.value : "{}",
        timeout: opts.timeoutMs ?? 120_000,
        // Base64 PNG payloads exceed safeFetch's default 10MB response cap, but
        // the body stays bounded: a cut-out is a PNG, not an archive.
        maxSize: MAX_IMAGE_OPS_RESPONSE_BYTES,
        handle401: false,
        proxy: proxyForUrl(url,),
      },);

      if (!result.ok) {
        getChildLogger("generation/matting",)?.warn("honkbox matting request failed", {
          status: result.status,
          detail: result.error.message.slice(0, 200,),
        },);

        throw new Error(`Honkbox matting returned HTTP ${String(result.status ?? 0,)}`,);
      }

      const encoded = result.data.outputs?.[0]?.b64_json;
      if (!encoded) { throw new Error("Honkbox matting returned no image",); }

      const sized = safeFromUint8Array(new Uint8Array(Buffer.from(encoded, "base64",),),);
      if (!sized.ok) { throw sized.error; }

      if (!looksLikePng(sized.buffer,)) {
        throw new Error("Honkbox matting returned a non-PNG payload",);
      }

      return sized.buffer;
    },
  };
}
