// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { OpenWebUiSourceManifest, } from "./types";

export const TOOL_FUNCTION_INVENTORY_WARNING =
  "OpenWebUI tool/function/skill artifacts are inert inventory only: untrusted, never execute, never register as loop-lore plugins/tools.";

export type KnownKind =
  | "tool"
  | "tool_history"
  | "function"
  | "function_history"
  | "skill"
  | "skill_history"
  | "skill_other";

export interface OpenWebUiToolFunctionInventoryItem {
  kind: KnownKind;
  source: "openwebui";
  sourceTable: string;
  sourceId: string;
  name: string | null;
  itemType: string | null;
  description: string | null;
  /** Small safe metadata summary (description/title/manifest hints only). No code/valves/spec bodies. */
  metaSummary: Record<string, unknown> | null;
  versionId: string | null;
  isActive: boolean | null;
  isGlobal: boolean | null;
  createdAt: number | null;
  updatedAt: number | null;
  /** Code/content bodies are never emitted. */
  codeState: "quarantined_omitted" | "none";
  /** Valves/secrets are never emitted. */
  valvesState: "redacted_omitted" | "none";
  untrusted: true;
  runtimeRegistered: false;
}

export interface OpenWebUiConfigKeyInventoryItem {
  key: string;
  /** Value is always omitted/redacted (names only). */
  valueState: "redacted_omitted";
  secretBearing: boolean;
}

export interface OpenWebUiToolFunctionInventory {
  items: OpenWebUiToolFunctionInventoryItem[];
  /** Relevant OpenWebUI config key names (tool/function/skill/plugin/valve related). Values never emitted. */
  configKeys: OpenWebUiConfigKeyInventoryItem[];
  warnings: string[];
  /** Counts by source table (present tables only). */
  counts: Record<string, number>;
}

export interface ReadOpenWebUiToolFunctionInventoryResult extends OpenWebUiToolFunctionInventory {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

export interface ExtractOpenWebUiToolFunctionInventoryOptions {
  /** Home path to redact from emitted strings. Default: `process.env.HOME`. Pass `null` to disable. */
  homePath?: string | null;
}
