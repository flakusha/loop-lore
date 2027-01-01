// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * tool-catalog.ts — frozen, versioned catalog for the assistant tool loop.
 *
 * The authored source is `TOOL_REGISTRY` plus the registered `ToolDefinition`
 * schemas. This module compiles them into one typed catalog and a sha256 over
 * canonical JSON, so the prompt, transcript rows and future SFT rows can
 * carry the same stamp. No config file or code generation: the hash is derived
 * at module load from the same source the tools themselves use.
 */
import { createHash, } from "node:crypto";
import { jsonStringifyOr, } from "../utils";
import { schemaFor, TOOL_REGISTRY, type ToolRegistryEntry, } from "./tool-registry";

/** One frozen catalog row: registry metadata + full schema + executor id. */
export interface CatalogEntry extends ToolRegistryEntry {
  /** Full description from the registered ToolDefinition. */
  readonly description: string;
  /** Full parameter schema from the registered ToolDefinition. */
  readonly parameters: Record<string, unknown>;
  /** Canonical name of the tool definition that executes a routed call. */
  readonly executorId: string;
}

export const TOOL_CATALOG_VERSION = "1";

/** The compiled catalog — one row per registered external tool. */
export const TOOL_CATALOG: readonly CatalogEntry[] = TOOL_REGISTRY.map((entry,) => {
  const schema = schemaFor(entry.name,);
  return {
    ...entry,
    description: schema?.description ?? entry.domain,
    parameters: schema?.parameters ?? {},
    executorId: entry.name,
  };
},);

/** Deterministic JSON: object keys sorted, arrays kept in their given order. */
function canonicalJson(value: unknown,): string {
  if (Array.isArray(value,)) {
    return `[${value.map(canonicalJson,).join(",",)}]`;
  }

  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${
      Object.keys(object,).sort().map((key,) => `${jsonStringifyOr(key,)}:${canonicalJson(object[key],)}`).join(",",)
    }}`;
  }

  return jsonStringifyOr(value, "null",);
}

/**
 * Hash a catalog snapshot. Entries are sorted by name before hashing, so the
 * hash is stable across restarts and source order.
 * @param entries catalog rows to hash
 * @returns 64-char sha256 hex digest
 */
export function catalogHash(entries: readonly CatalogEntry[],): string {
  const ordered = [...entries,].sort((a, b,) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return createHash("sha256",).update(canonicalJson(ordered,),).digest("hex",);
}

/** The hash of the shipped catalog. */
export const TOOL_CATALOG_HASH = catalogHash(TOOL_CATALOG,);

/** Stamp shared by the prompt, transcript metadata and future SFT rows. */
export interface ToolCatalogStamp {
  readonly tool_catalog_version: string;
  readonly tool_catalog_hash: string;
}

export function toolCatalogStamp(): ToolCatalogStamp {
  return {
    tool_catalog_version: TOOL_CATALOG_VERSION,
    tool_catalog_hash: TOOL_CATALOG_HASH,
  };
}

/** Metadata document merged into `messages.metadata` on transcript rows. */
export const TOOL_CATALOG_METADATA_JSON = jsonStringifyOr({
  tool_catalog: toolCatalogStamp(),
},);

/**
 * Resolve a model-emitted tool name to its executor id.
 *
 * Argument translation is identity: each registered ToolDefinition owns its
 * contract (`rtk_run` argv array, `ctx_call` name+args), so params pass through
 * unchanged. Unknown names are rejected downstream against the advertised set.
 * @param name name emitted by the model
 * @returns executor id (the name itself for non-catalog plugin tools)
 */
export function rerouteCatalogTool(name: string,): string {
  return TOOL_CATALOG.find((entry,) => entry.name === name)?.executorId ?? name;
}
