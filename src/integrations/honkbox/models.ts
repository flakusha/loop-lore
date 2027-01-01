// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox model catalog discovery.
 *
 * One bounded GET against the landed `GET /v1/models` contract. Unlike the
 * generic OpenAI-compatible listModels dispatcher, honkbox's catalog mixes
 * LLMs with SD/LoRA/etc entries: every kind is returned so each caller picks
 * its own. `baseUrl` already includes `/v1`. No outcome throws.
 */

import type { ModelLimits, } from "../../config/schema";
import { safeFetch, } from "../../utils";
import { normalizeHonkboxBaseUrl, } from "./capabilities";

/** Models endpoint relative to the `/v1`-inclusive provider base URL. */
export const HONKBOX_MODELS_PATH = "/models";

/** Discovery deadline when the caller does not narrow it. */
export const DEFAULT_HONKBOX_MODELS_TIMEOUT_MS = 3_000;

/**
 * Content kind a model entry names.
 *
 * The known members mirror the legacy flat `modalities` vocabulary
 * (`"text"`, `"image"`, `"audio"`); the `(string & {})` arm carries an
 * unknown future kind through instead of rejecting it.
 */
export type HonkboxModalityName = "text" | "image" | "audio" | (string & {});

/**
 * Nested modality the server advertises on a model entry.
 *
 * Input and output stay separate — a model may accept images and emit only
 * text. A side the document does not name stays absent (never an empty list),
 * so an unnamed side is never read as "text".
 */
export interface HonkboxModelModality {
  /** Content kinds the model accepts. */
  readonly input?: readonly HonkboxModalityName[];
  /** Content kinds the model emits. */
  readonly output?: readonly HonkboxModalityName[];
}

/** Nested per-model capability flags the server advertises on a catalog entry. */
export interface HonkboxModelCapabilities {
  /** Chat-template conversation turns. */
  readonly chat?: boolean;
  /** OpenAI-style tool/function calling. */
  readonly toolCalling?: boolean;
  /** Vision (`image` content parts). */
  readonly vision?: boolean;
  /** Embedding vectors. */
  readonly embeddings?: boolean;
}

/** One honkbox catalog entry — the selector-relevant slice of the wire DTO. */
export interface HonkboxModelRecord {
  /** Request id — operator alias when bound, else the registry slug. */
  readonly id: string;
  /** Stable registry slug, always present regardless of an alias. */
  readonly slug: string;
  /** Lowercase model kind (`llm`, `sd`, `lora`, …); `unknown` when absent. */
  readonly kind: string;
  /** GGUF-reported context length, when probed. */
  readonly contextLength?: number;
  /** Generation cap — honkbox reports none today. */
  readonly maxOutput?: number;
  /** Nested I/O modality — absent unless the server names one. */
  readonly modality?: HonkboxModelModality;
  /** Flat `tool_calling` mirror (or the nested flag when flat is absent). */
  readonly toolCalling?: boolean;
  /** Nested capability flags — absent unless the server names one. */
  readonly capabilities?: HonkboxModelCapabilities;
}

/** Discovery outcome — transport, HTTP and parse failures are Results. */
export type HonkboxModelsResult =
  | { ok: true; models: HonkboxModelRecord[] }
  | {
    ok: false;
    reason: "invalid-base-url" | "unreachable" | "http-error" | "malformed-response";
    detail: string;
    httpStatus?: number;
  };

/** Read one modality side; only names the document states are kept. */
function parseModalitySide(raw: unknown,): HonkboxModalityName[] | undefined {
  if (!Array.isArray(raw,)) { return undefined; }
  const names: HonkboxModalityName[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.length > 0) { names.push(entry,); }
  }

  return names.length > 0 ? names : undefined;
}

/**
 * Read the nested `modality` the server advertises. Absent unless the
 * document names one — an unnamed side is never read as "text".
 */
function parseModelModality(raw: unknown,): HonkboxModelModality | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) { return undefined; }
  const entry = raw as Record<string, unknown>;
  const input = parseModalitySide(entry.input,);
  const output = parseModalitySide(entry.output,);
  if (input === undefined && output === undefined) { return undefined; }

  return {
    ...(input !== undefined ? { input, } : {}),
    ...(output !== undefined ? { output, } : {}),
  };
}

/** Read the nested `capabilities` flags; only boolean fields are kept. */
function parseModelCapabilities(raw: unknown,): HonkboxModelCapabilities | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) { return undefined; }
  const entry = raw as Record<string, unknown>;
  const flag = (key: string,): boolean | undefined => (typeof entry[key] === "boolean" ? entry[key] : undefined);
  const chat = flag("chat",);
  const toolCalling = flag("tool_calling",);
  const vision = flag("vision",);
  const embeddings = flag("embeddings",);
  if (chat === undefined && toolCalling === undefined && vision === undefined && embeddings === undefined) {
    return undefined;
  }

  return {
    ...(chat !== undefined ? { chat, } : {}),
    ...(toolCalling !== undefined ? { toolCalling, } : {}),
    ...(vision !== undefined ? { vision, } : {}),
    ...(embeddings !== undefined ? { embeddings, } : {}),
  };
}

/** Read one `data[]` element; entries without an id are not selectable. */
function parseModelRecord(raw: unknown,): HonkboxModelRecord | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) { return undefined; }
  const entry = raw as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id.length === 0) { return undefined; }

  const slug = typeof entry.slug === "string" && entry.slug.length > 0 ? entry.slug : entry.id;
  const kind = typeof entry.kind === "string" && entry.kind.length > 0 ? entry.kind : "unknown";
  const contextLength = typeof entry.context_length === "number" && Number.isFinite(entry.context_length,)
    ? entry.context_length
    : undefined;

  const maxOutput = typeof entry.max_output === "number" && Number.isFinite(entry.max_output,)
    ? entry.max_output
    : undefined;

  const modality = parseModelModality(entry.modality,);
  const capabilities = parseModelCapabilities(entry.capabilities,);
  const flatToolCalling = typeof entry.tool_calling === "boolean" ? entry.tool_calling : undefined;
  const toolCalling = flatToolCalling ?? capabilities?.toolCalling;

  return {
    id: entry.id,
    slug,
    kind,
    ...(contextLength !== undefined ? { contextLength, } : {}),
    ...(maxOutput !== undefined ? { maxOutput, } : {}),
    ...(modality !== undefined ? { modality, } : {}),
    ...(toolCalling !== undefined ? { toolCalling, } : {}),
    ...(capabilities !== undefined ? { capabilities, } : {}),
  };
}

/**
 * Probe one honkbox instance's model catalog. Never throws — every outcome
 * maps onto {@link HonkboxModelsResult}.
 * @param baseUrl - `/v1`-inclusive provider base URL
 * @param apiKey - optional bearer credential
 * @returns all discovered models, or a typed reason when discovery fails
 */
export async function discoverHonkboxModels(
  baseUrl: string,
  apiKey?: string,
): Promise<HonkboxModelsResult> {
  const base = normalizeHonkboxBaseUrl(baseUrl,);
  if (!base) {
    return { ok: false, reason: "invalid-base-url", detail: "baseUrl must not be blank", };
  }

  const url = `${base}${HONKBOX_MODELS_PATH}`;
  const result = await safeFetch<unknown>(url, {
    timeout: DEFAULT_HONKBOX_MODELS_TIMEOUT_MS,
    handle401: false,
    ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}`, }, } : {}),
  },);

  if (!result.ok) {
    if (result.status === undefined) {
      return { ok: false, reason: "unreachable", detail: result.error.message, };
    }

    if (result.status < 200 || result.status >= 300) {
      return {
        ok: false,
        reason: "http-error",
        detail: `models request answered HTTP ${String(result.status,)}: ${result.error.message}`,
        httpStatus: result.status,
      };
    }

    return {
      ok: false,
      reason: "malformed-response",
      detail: result.error.message,
      httpStatus: result.status,
    };
  }

  const envelope = result.data;
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope,)) {
    return { ok: false, reason: "malformed-response", detail: "models response is not an object", };
  }

  const data = (envelope as Record<string, unknown>).data;
  if (!Array.isArray(data,)) {
    return { ok: false, reason: "malformed-response", detail: "models response has no data[] array", };
  }

  const models: HonkboxModelRecord[] = [];
  for (const raw of data) {
    const model = parseModelRecord(raw,);
    if (model) { models.push(model,); }
  }

  return { ok: true, models, };
}

/**
 * Map discovered ids onto `ProviderInstanceConfig.models`. Limits are 0 when
 * honkbox did not probe them — advisory only; selection keys off the id.
 * @param models - discovered catalog entries
 * @returns id → limits map
 */
export function honkboxModelLimits(models: HonkboxModelRecord[],): Record<string, ModelLimits> {
  return Object.fromEntries(models.map((model,) =>
    [
      model.id,
      { contextLimit: model.contextLength ?? 0, maxOutput: model.maxOutput ?? 0, },
    ] as const
  ),);
}

/**
 * Read-only role-selection hints derived from one catalog record —
 * display/ranking input only. Hints never switch roles or providers
 * automatically and never override `resolveModelRole`.
 *
 * A field is present only when the record positively supports it:
 * unknown kinds/modalities and missing fields yield no hint for that
 * side, never a fabricated one. The `tools` hint comes from the parsed
 * `toolCalling` flag (flat or nested) being exactly `true`. Input and
 * output modality stay separate: image *output* (e.g. an `sd` entry)
 * does not produce a vision hint.
 */
export interface HonkboxModelRoleHints {
  /** `kind: "llm"` — candidate for chat roles. */
  readonly chat?: true;
  /** `modality.input` names `"image"` — candidate for vision input. */
  readonly vision?: true;
  /** `kind: "embedding"` — candidate for embedding roles. */
  readonly embeddings?: true;
  /** Parsed `toolCalling === true` — candidate for tool-calling roles. */
  readonly tools?: true;
  /** Probed context length, passed through unbucketed when present. */
  readonly contextLength?: number;
}

/**
 * Map one honkbox catalog record to its read-only role hints. Pure and
 * total: malformed records degrade to empty hints, never a throw.
 * @param model - one parsed catalog record
 * @returns the derived hints (absent fields mean "no evidence")
 */
export function honkboxModelRoleHints(model: HonkboxModelRecord,): HonkboxModelRoleHints {
  if (typeof model !== "object" || model === null) { return {}; }

  const input = model.modality?.input;
  const contextLength = model.contextLength;

  return {
    ...(model.kind === "llm" ? { chat: true as const, } : {}),
    ...(Array.isArray(input,) && input.includes("image",) ? { vision: true as const, } : {}),
    ...(model.kind === "embedding" ? { embeddings: true as const, } : {}),
    ...(model.toolCalling === true ? { tools: true as const, } : {}),
    ...(typeof contextLength === "number" && Number.isFinite(contextLength,) && contextLength > 0
      ? { contextLength, }
      : {}),
  };
}
