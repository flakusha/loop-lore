// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { asRecord, asString, } from "../../utils";
import type { HonkboxCapabilities, } from "./capabilities";

export function parseHonkboxCapabilities(
  data: unknown,
): { ok: true; capabilities: HonkboxCapabilities } | { ok: false; error: string } {
  if (typeof data !== "object" || data === null || Array.isArray(data,)) {
    return { ok: false, error: "capabilities response is not a JSON object", };
  }

  const doc = data as Record<string, unknown>;
  const apiVersion = asString(doc.api_version,);
  if (!apiVersion) {
    return { ok: false, error: "capabilities response has no api_version", };
  }

  const server = asRecord(doc.server,);
  const features = asRecord(doc.features,);
  const formats = asRecord(doc.formats,);
  const limits = asRecord(formats?.limits,);
  const compression = asRecord(limits?.output_compression,);
  const auth = asRecord(doc.auth,);
  const queue = asRecord(doc.queue,);
  const vision = asRecord(features?.vision,);
  const controlnet = asRecord(features?.controlnet,);
  const audioCpp = asRecord(features?.audio_cpp,);
  const imageOps = asRecord(doc.image_ops,);
  const openscadLimits = asRecord(doc.openscad_limits,);
  const tools = asRecord(doc.tools,);
  const recognition = asRecord(doc.recognition,);
  const externalTools = asRecord(doc.external_tools,);
  const storage = asRecord(doc.storage,);
  const scopes = asRecord(doc.scopes,);
  const nsfw = asRecord(doc.nsfw,);
  const mesh = asRecord(doc.mesh,);
  const signedUrls = asRecord(doc.signed_urls,);
  const licenses = asRecord(doc.licenses,);
  const modelLifecycle = asRecord(doc.model_lifecycle,);
  const lifecycleDownloads = asRecord(modelLifecycle?.downloads,);
  const lifecycleSharing = asRecord(modelLifecycle?.sharing,);
  const downloads = asRecord(doc.downloads,);
  const modelCatalogSearch = asRecord(doc.model_catalog_search,);

  return {
    ok: true,
    capabilities: {
      apiVersion,
      server: {
        name: asString(server?.name,) ?? "honkbox",
        version: asString(server?.version,) ?? "",
      },
      features: {
        vision: {
          built: asBool(vision?.built,),
          models: asNumber(vision?.models,),
        },
        controlnet: {
          available: asBool(controlnet?.available,),
          models: asNumber(controlnet?.models,),
        },
        lora: asBool(features?.lora,),
        video: asBool(features?.video,),
        decisions: asBool(features?.decisions,),
        ...(audioCpp
          ? {
            audioCpp: {
              built: asBool(audioCpp.built,),
              sttFamilies: asStringArray(audioCpp.stt_families,),
              ttsFamilies: asStringArray(audioCpp.tts_families,),
            },
          }
          : {}),
        jobs: asBool(features?.jobs,),
        events: asBool(features?.events,),
        vad: asBool(features?.vad,),
        experimentalAshSd: asBool(features?.experimental_ash_sd,),
        blender: asBool(features?.blender,),
        openscad: asBool(features?.openscad,),
        artifactDelivery: asBool(features?.artifact_delivery,),
        rerank: asBool(features?.rerank,),
        pythonSidecar: asBool(features?.python_sidecar,),
        texturePostprocess: asBool(features?.texture_postprocess,),
        fizgig: asBool(features?.fizgig,),
        residencyControl: asBool(features?.residency_control,),
      },
      formats: {
        read: asStringArray(formats?.read,),
        write: asRecordArray(formats?.write,).map((row,) => ({
          format: asString(row.format,) ?? "",
          compression: asBool(row.compression,),
        })),
        limits: {
          outputCompression: {
            min: asNumber(compression?.min,),
            max: asNumber(compression?.max,),
            appliesTo: asString(compression?.applies_to,) ?? "",
          },
          bodyBytes: asNumber(limits?.body_bytes,),
        },
      },
      auth: { mode: asString(auth?.mode,) ?? "none", },
      ...(openscadLimits
        ? {
          openscadLimits: {
            maxOutputBytes: asNumber(openscadLimits.max_output_bytes,),
            defaultTimeoutSecs: asNumber(openscadLimits.default_timeout_secs,),
            maxTimeoutSecs: asNumber(openscadLimits.max_timeout_secs,),
            minDimensionMm: asNumber(openscadLimits.min_dimension_mm,),
            maxDimensionMm: asNumber(openscadLimits.max_dimension_mm,),
            minSegments: asNumber(openscadLimits.min_segments,),
            maxSegments: asNumber(openscadLimits.max_segments,),
          },
        }
        : {}),
      ...(scopes
        ? {
          scopes: {
            enabled: asBool(scopes.enabled,),
            consumers: asStringArray(scopes.scopes,),
          },
        }
        : {}),
      queue: {
        gpuSlots: asNumber(queue?.gpu_slots,),
        queueWaitSecs: asNumber(queue?.queue_wait_secs,),
        retryAfterSecs: asNumber(queue?.retry_after_secs,),
        kinds: asRecordArray(queue?.kinds,).map((row,) => ({
          kind: asString(row.kind,) ?? "",
          queueCap: asNumber(row.queue_cap,),
          ttlSecs: asNumber(row.ttl_secs,),
        })),
      },
      ...(imageOps
        ? {
          imageOps: {
            ops: asStringArray(imageOps.ops,),
            mattingAvailable: asBool(imageOps.matting_available,),
          },
        }
        : {}),
      ...(tools
        ? {
          tools: {
            toolChoiceHonored: asStringArray(tools.tool_choice_honored,),
            toolChoiceClamped: asStringArray(tools.tool_choice_clamped,),
            toolChoiceNamedFunctionClamped: asBool(tools.tool_choice_named_function_clamped,),
            parallelToolCalls: asBool(tools.parallel_tool_calls,),
          },
        }
        : {}),
      ...(recognition
        ? {
          recognition: {
            barcode: asBool(recognition.barcode,),
            ocr: asBool(recognition.ocr,),
          },
        }
        : {}),
      ...(nsfw
        ? {
          nsfw: { available: asBool(nsfw.available,), },
        }
        : {}),
      ...(mesh
        ? {
          mesh: { enabled: asBool(mesh.enabled,), },
        }
        : {}),
      ...(signedUrls
        ? {
          signedUrls: { enabled: asBool(signedUrls.enabled,), },
        }
        : {}),
      ...(licenses
        ? {
          licenses: {
            rows: asRecordArray(licenses.rows,).map((row,) => {
              const licenseUrl = asString(row.license_url,);
              const territory = asString(row.territory,);
              const sourceUrl = asString(row.source_url,);
              const sha256 = asString(row.sha256,);
              const attributionText = asString(row.attribution_text,);
              return {
                license: asString(row.license,) ?? "",
                ...(licenseUrl ? { licenseUrl, } : {}),
                ...(territory ? { territory, } : {}),
                commercialTerms: asString(row.commercial_terms,) ?? "",
                gated: asBool(row.gated,),
                ...(sourceUrl ? { sourceUrl, } : {}),
                ...(sha256 ? { sha256, } : {}),
                ...(attributionText ? { attributionText, } : {}),
              };
            },),
          },
        }
        : {}),
      ...(modelLifecycle
        ? {
          modelLifecycle: {
            refresh: asBool(modelLifecycle.refresh,),
            delete: asBool(modelLifecycle.delete,),
            unload: asBool(modelLifecycle.unload,),
            fit: asBool(modelLifecycle.fit,),
            downloads: {
              dryRun: asBool(lifecycleDownloads?.dry_run,),
              resume: asBool(lifecycleDownloads?.resume,),
              cancel: asBool(lifecycleDownloads?.cancel,),
              providers: asStringArray(lifecycleDownloads?.providers,),
            },
            sharing: {
              dryRun: asBool(lifecycleSharing?.dry_run,),
              methods: asStringArray(lifecycleSharing?.methods,),
              consumers: asStringArray(lifecycleSharing?.consumers,),
            },
          },
        }
        : {}),
      ...(downloads
        ? {
          downloads: {
            providers: asRecordArray(downloads.providers,).map((row,) => {
              const integrity = asString(row.integrity,);
              const rateLimitPolicy = asString(row.rate_limit_policy,);
              return {
                provider: asString(row.provider,) ?? "",
                implemented: asBool(row.implemented,),
                ...(integrity ? { integrity, } : {}),
                ...(row.resume === true || row.resume === false ? { resume: row.resume, } : {}),
                ...(rateLimitPolicy ? { rateLimitPolicy, } : {}),
              };
            },).filter((row,) => row.provider.length > 0),
          },
        }
        : {}),
      ...(modelCatalogSearch
        ? {
          modelCatalogSearch: {
            sources: asStringArray(modelCatalogSearch.sources,),
          },
        }
        : {}),
      ...(externalTools
        ? {
          externalTools: {
            tools: asRecordArray(externalTools.tools,).map((row,) => {
              const version = asString(row.version,);
              const unavailable = asString(row.unavailable,);
              return {
                id: asString(row.id,) ?? "",
                ...(version ? { version, } : {}),
                capabilities: asStringArray(row.capabilities,),
                devices: asStringArray(row.devices,),
                available: asBool(row.available,),
                ...(unavailable ? { unavailable, } : {}),
              };
            },),
          },
        }
        : {}),
      storage: { dataDirPresent: asBool(storage?.data_dir_present,), },
      openapi: asString(doc.openapi,) ?? "",
      models: asString(doc.models,) ?? "",
    },
  };
}

/** @param value - unknown JSON value
 * @returns a boolean (absent/non-boolean is false)
 */
function asBool(value: unknown,): boolean {
  return value === true;
}

/** @param value - unknown JSON value
 * @returns a finite number (absent/non-number is 0)
 */
function asNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : 0;
}

/** @param value - unknown JSON value
 * @returns an array of non-empty strings
 */
function asStringArray(value: unknown,): string[] {
  if (!Array.isArray(value,)) { return []; }
  const out: string[] = [];
  for (const entry of value) {
    const text = asString(entry,);
    if (text) { out.push(text,); }
  }

  return out;
}

/** @param value - unknown JSON value
 * @returns an array of object views
 */
function asRecordArray(value: unknown,): Record<string, unknown>[] {
  if (!Array.isArray(value,)) { return []; }
  const out: Record<string, unknown>[] = [];
  for (const entry of value) {
    const obj = asRecord(entry,);
    if (obj) { out.push(obj,); }
  }

  return out;
}
