// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * llama-server router HTTP discovery: `/props` identity and `/v1/models`
 * cached presets. Binary introspection lives in `./binary-probe`.
 *
 * Router mode runs llama-server without a model path. The live router
 * answers `GET /props` (capability/role/build info) and `GET /v1/models`
 * (cached presets with architecture and context length). No outcome throws.
 */

import type { ModelLimits, } from "../../config/schema";
import { safeFetch, } from "../../utils";

/** Discovery deadline when the caller does not narrow the router probe. */
const DEFAULT_LLAMA_SERVER_ROUTER_TIMEOUT_MS = 3_000;

// ── Router HTTP probe ────────────────────────────────────

/** Model I/O modalities advertised by a router entry. */
export interface LlamaServerModelArchitecture {
  /** Accepted content kinds (`input_modalities` on the wire). */
  readonly inputModalities?: readonly string[];
  /** Emitted content kinds (`output_modalities` on the wire). */
  readonly outputModalities?: readonly string[];
}

/** One `/v1/models` entry served by a llama-server router. */
export interface LlamaServerModelRecord {
  /** Request model id (also the cache preset selector). */
  readonly id: string;
  /** Entry origin (`cache`, `local`, …). */
  readonly source?: string;
  /** Load-state value (`loaded`, `unloaded`, …). */
  readonly status?: string;
  /** Advertised input/output modalities. */
  readonly architecture?: LlamaServerModelArchitecture;
  /** Per-request usable context window in tokens, when reported. */
  readonly contextLength?: number;
  /** OpenAI-compatible owner (`llamacpp`). */
  readonly ownedBy?: string;
  /** Alternate model names, when reported. */
  readonly aliases?: readonly string[];
  /** Router tags, when reported. */
  readonly tags?: readonly string[];
}

/** Successful router probe: `/props` identity plus `/v1/models` entries. */
export interface LlamaServerRouterInfo {
  /** Server role reported by `/props` (`router`, `model`, …); null if absent. */
  readonly role: string | null;
  /** Build string reported by `/props`; null if absent. */
  readonly buildInfo: string | null;
  /** Models listed by `/v1/models`. */
  readonly models: LlamaServerModelRecord[];
}

/** Typed router discovery failures. */
export type LlamaServerRouterReason = "invalid-base-url" | "unreachable" | "http-error" | "malformed-response";

/** Router probe outcome — transport, HTTP and parse failures are Results. */
export type LlamaServerRouterDiscoveryResult =
  | { ok: true; info: LlamaServerRouterInfo }
  | {
    ok: false;
    reason: LlamaServerRouterReason;
    detail: string;
    httpStatus?: number;
  };

function nonEmptyString(raw: unknown,): string | undefined {
  if (typeof raw !== "string") { return undefined; }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function stringArray(raw: unknown,): string[] | undefined {
  if (!Array.isArray(raw,)) { return undefined; }
  const values = raw.filter((item,): item is string => typeof item === "string" && item.length > 0);
  return values.length > 0 ? values : undefined;
}

function parseArchitecture(raw: unknown,): LlamaServerModelArchitecture | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) { return undefined; }
  const entry = raw as Record<string, unknown>;
  const inputModalities = stringArray(entry.input_modalities,);
  const outputModalities = stringArray(entry.output_modalities,);
  if (inputModalities === undefined && outputModalities === undefined) { return undefined; }
  return {
    ...(inputModalities !== undefined ? { inputModalities, } : {}),
    ...(outputModalities !== undefined ? { outputModalities, } : {}),
  };
}

function parseStatus(raw: unknown,): string | undefined {
  if (typeof raw === "string") { return nonEmptyString(raw,); }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw,)) {
    return nonEmptyString((raw as Record<string, unknown>).value,);
  }

  return undefined;
}

function parseModelRecord(raw: unknown,): LlamaServerModelRecord | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) { return undefined; }
  const entry = raw as Record<string, unknown>;
  const id = nonEmptyString(entry.id,);
  if (id === undefined) { return undefined; }

  const source = nonEmptyString(entry.source,);
  const status = parseStatus(entry.status,);
  const architecture = parseArchitecture(entry.architecture,);
  const contextLength = typeof entry.context_length === "number" && Number.isFinite(entry.context_length,)
    ? entry.context_length
    : undefined;

  const ownedBy = nonEmptyString(entry.owned_by,);
  const aliases = stringArray(entry.aliases,);
  const tags = stringArray(entry.tags,);

  return {
    id,
    ...(source !== undefined ? { source, } : {}),
    ...(status !== undefined ? { status, } : {}),
    ...(architecture !== undefined ? { architecture, } : {}),
    ...(contextLength !== undefined ? { contextLength, } : {}),
    ...(ownedBy !== undefined ? { ownedBy, } : {}),
    ...(aliases !== undefined ? { aliases, } : {}),
    ...(tags !== undefined ? { tags, } : {}),
  };
}

function parseBaseUrls(baseUrl: string,): { propsUrl: string; modelsUrl: string } | null {
  const trimmed = baseUrl.trim();
  if (trimmed === "") { return null; }
  let parsed: URL;
  try {
    parsed = new URL(trimmed,);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { return null; }
  parsed.hash = "";
  parsed.search = "";
  if (!parsed.pathname.endsWith("/",)) { parsed.pathname += "/"; }

  return {
    propsUrl: new URL("/props", parsed,).toString(),
    modelsUrl: new URL("models", parsed,).toString(),
  };
}

type JsonFetchOutcome =
  | { ok: true; data: unknown }
  | { ok: false; reason: Exclude<LlamaServerRouterReason, "invalid-base-url">; detail: string; httpStatus?: number };

async function getJson(url: string, timeoutMs: number,): Promise<JsonFetchOutcome> {
  const result = await safeFetch<unknown>(url, { timeout: timeoutMs, handle401: false, },);
  if (!result.ok) {
    if (result.status === undefined) {
      return { ok: false, reason: "unreachable", detail: result.error.message, };
    }

    if (result.status < 200 || result.status >= 300) {
      return {
        ok: false,
        reason: "http-error",
        detail: `request answered HTTP ${String(result.status,)}: ${result.error.message}`,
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

  return { ok: true, data: result.data, };
}

/**
 * Probe a llama-server's router endpoints. `baseUrl` is the `/v1`-inclusive
 * provider base URL: `/props` is read at the origin root, `/models` under the
 * configured base path. Never throws.
 * @param baseUrl - provider base URL, e.g. `http://127.0.0.1:9011/v1`
 * @param options - optional timeout override
 * @returns router info on success, or a typed failure reason
 */
export async function discoverLlamaServerRouter(
  baseUrl: string,
  options: { timeoutMs?: number } = {},
): Promise<LlamaServerRouterDiscoveryResult> {
  const urls = parseBaseUrls(baseUrl,);
  if (!urls) {
    return { ok: false, reason: "invalid-base-url", detail: "baseUrl must be a non-blank http(s) URL", };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_LLAMA_SERVER_ROUTER_TIMEOUT_MS;
  const propsResult = await getJson(urls.propsUrl, timeoutMs,);
  if (!propsResult.ok) { return propsResult; }
  if (typeof propsResult.data !== "object" || propsResult.data === null || Array.isArray(propsResult.data,)) {
    return { ok: false, reason: "malformed-response", detail: "props response is not an object", };
  }

  const props = propsResult.data as Record<string, unknown>;
  const role = nonEmptyString(props.role,) ?? null;
  const buildInfo = nonEmptyString(props.build_info,) ?? nonEmptyString(props.buildInfo,) ?? null;

  const modelsResult = await getJson(urls.modelsUrl, timeoutMs,);
  if (!modelsResult.ok) { return modelsResult; }
  if (typeof modelsResult.data !== "object" || modelsResult.data === null || Array.isArray(modelsResult.data,)) {
    return { ok: false, reason: "malformed-response", detail: "models response is not an object", };
  }

  const data = (modelsResult.data as Record<string, unknown>).data;
  if (!Array.isArray(data,)) {
    return { ok: false, reason: "malformed-response", detail: "models response has no data[] array", };
  }

  const models: LlamaServerModelRecord[] = [];
  for (const raw of data) {
    const model = parseModelRecord(raw,);
    if (model) { models.push(model,); }
  }

  return { ok: true, info: { role, buildInfo, models, }, };
}

/**
 * Map discovered router model ids onto `ProviderInstanceConfig.models`.
 * Limits are 0 when the router did not report a context length — advisory
 * only; selection keys off the id.
 * @param models - discovered router model entries
 * @returns id → limits map
 */
export function llamaServerModelLimits(models: readonly LlamaServerModelRecord[],): Record<string, ModelLimits> {
  return Object.fromEntries(
    models.map((model,) =>
      [
        model.id,
        { contextLimit: model.contextLength ?? 0, maxOutput: 0, },
      ] as const
    ),
  );
}
