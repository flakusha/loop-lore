// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Capability projection for the admin honkbox status panel.
 *
 * The honkbox capability document advertises far more than the availability
 * and queue fields the status route exposes. This module projects the
 * operator-relevant remainder (feature flags, writable formats, output
 * compression limits, per-kind queue rows and the recognition surface) and
 * deliberately omits every value that could carry a URL, a credential or a
 * filesystem path.
 */

import { t, } from "elysia";
import { type HonkboxProbeResult, isHonkboxFeatureEnabled, } from "../../integrations/honkbox/capabilities";

/** One writable output container the server accepts. */
export interface HonkboxWriteFormatView {
  readonly format: string;
  readonly compression: boolean;
}

/** Output-compression bounds plus the request-body ceiling. */
export interface HonkboxOutputCompressionView {
  readonly min: number;
  readonly max: number;
  readonly appliesTo: string;
  readonly bodyBytes: number;
}

/** One per-kind admission queue row. */
export interface HonkboxQueueKindView {
  readonly kind: string;
  readonly queueCap: number;
  readonly ttlSecs: number;
}

/** Recognizer surface; null when the server advertised no recognizers. */
export interface HonkboxRecognitionView {
  readonly barcode: boolean;
  readonly ocr: boolean;
}

/** The projected capability surface; every field empty when unavailable. */
export interface HonkboxCapabilitiesView {
  /** Flattened feature flags keyed by camelCase capability name. */
  readonly features: Readonly<Record<string, boolean>>;
  readonly writeFormats: readonly HonkboxWriteFormatView[];
  readonly outputCompression: HonkboxOutputCompressionView;
  readonly queueKinds: readonly HonkboxQueueKindView[];
  readonly recognition: HonkboxRecognitionView | null;
}

/** Response schema for the projected capability surface. */
export const HonkboxCapabilitiesResponse = t.Object({
  features: t.Record(t.String(), t.Boolean(),),
  writeFormats: t.Array(t.Object({
    format: t.String(),
    compression: t.Boolean(),
  },),),
  outputCompression: t.Object({
    min: t.Number(),
    max: t.Number(),
    appliesTo: t.String(),
    bodyBytes: t.Number(),
  },),
  queueKinds: t.Array(t.Object({
    kind: t.String(),
    queueCap: t.Number(),
    ttlSecs: t.Number(),
  },),),
  recognition: t.Union([
    t.Object({ barcode: t.Boolean(), ocr: t.Boolean(), },),
    t.Null(),
  ],),
},);

/** Fail-closed empty projection: no flag, no format, no queue row. */
export function emptyCapabilitiesView(): HonkboxCapabilitiesView {
  return {
    features: {},
    writeFormats: [],
    outputCompression: { min: 0, max: 0, appliesTo: "", bodyBytes: 0, },
    queueKinds: [],
    recognition: null,
  };
}

/**
 * Project the parsed capability document onto the operator-visible surface.
 * Feature flags fail closed for an unsupported contract; the parsed format and
 * queue rows still surface so an operator can see what the server offered.
 * @param probe - the successful probe outcome
 * @returns the projected capabilities; empty when the probe failed
 */
export function capabilitiesView(probe: HonkboxProbeResult,): HonkboxCapabilitiesView {
  if (!probe.ok) { return emptyCapabilitiesView(); }

  const { capabilities, } = probe;
  return {
    features: {
      vision: isHonkboxFeatureEnabled(probe, "vision",),
      controlnet: isHonkboxFeatureEnabled(probe, "controlnet",),
      lora: isHonkboxFeatureEnabled(probe, "lora",),
      vad: isHonkboxFeatureEnabled(probe, "vad",),
      recognition: isHonkboxFeatureEnabled(probe, "recognition",),
      decisions: isHonkboxFeatureEnabled(probe, "decisions",),
      rerank: isHonkboxFeatureEnabled(probe, "rerank",),
      texturePostprocess: isHonkboxFeatureEnabled(probe, "texture_postprocess",),
      fizgig: isHonkboxFeatureEnabled(probe, "fizgig",),
      nsfw: isHonkboxFeatureEnabled(probe, "nsfw",),
      mesh: isHonkboxFeatureEnabled(probe, "mesh",),
      signedUrls: isHonkboxFeatureEnabled(probe, "signed_urls",),
      artifactDelivery: isHonkboxFeatureEnabled(probe, "artifactDelivery",),
      imageOps: isHonkboxFeatureEnabled(probe, "imageOps",),
      audioCpp: isHonkboxFeatureEnabled(probe, "audio_cpp",),
    },
    writeFormats: capabilities.formats.write
      .filter((row,) => row.format.length > 0)
      .map((row,) => ({ format: row.format, compression: row.compression, })),
    outputCompression: {
      min: capabilities.formats.limits.outputCompression.min,
      max: capabilities.formats.limits.outputCompression.max,
      appliesTo: capabilities.formats.limits.outputCompression.appliesTo,
      bodyBytes: capabilities.formats.limits.bodyBytes,
    },
    queueKinds: capabilities.queue.kinds
      .filter((row,) => row.kind.length > 0)
      .map((row,) => ({ kind: row.kind, queueCap: row.queueCap, ttlSecs: row.ttlSecs, })),
    recognition: capabilities.recognition
      ? { barcode: capabilities.recognition.barcode, ocr: capabilities.recognition.ocr, }
      : null,
  };
}
