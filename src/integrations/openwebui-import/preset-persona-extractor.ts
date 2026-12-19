// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 609
// Cohesive preset/persona extractor: model-id parsing, sampling allowlist and persona mapping share the preset extraction pass.

import { Database, } from "bun:sqlite";
import { isRecord, safeJsonParse, } from "../../utils";
import {
  defaultRedactHomePath,
  isDeniedConfigKey,
  redactHomePath,
  redactManifestPaths,
} from "./redaction";
import {
  collectOpenWebUiCounts,
  countOpenWebUiSkippedSecrets,
  detectOpenWebUiSchema,
  openReadOnlySqlite,
  snapshotOpenWebUiDb,
} from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";

const SOURCE = "openwebui" as const;

const ALLOWLISTED_SAMPLING_PARAMS = [
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "frequency_penalty",
] as const;

const BACKEND_PROVENANCE_PARAM_KEYS = [
  "num_gpu",
  "keep_alive",
  "custom_params",
] as const;

const SAFE_MODEL_META_KEYS = ["description", "capabilities", "tags",] as const;

const DENIED_RECORD_KEY =
  /(^|_)(api_?key|password|passwd|token|cookie|secret|credential|mfa|session_stamp|refresh_token|access_token|authorization)($|_)/i;

export type OpenWebUiModelIdKind = "local_path" | "ref";

export interface OpenWebUiModelIdRef {
  /** Original id, redacted/sanitized (never raw local-home path). */
  original: string;
  /** Basename/label for display; full local path never kept. */
  label: string;
  kind: OpenWebUiModelIdKind;
}

export type OpenWebUiAllowlistedSamplingParams = Partial<
  Record<(typeof ALLOWLISTED_SAMPLING_PARAMS)[number], number>
>;

export interface OpenWebUiModelPresetProvenance {
  source: typeof SOURCE;
  table: "model";
  sourceId: string;
  /** Only non-secret, backend-specific keys, redacted. */
  backendParams?: Record<string, unknown>;
  /** Safe non-secret meta subset, redacted. */
  meta?: Record<string, unknown>;
}

export interface OpenWebUiModelPresetImport {
  sourceId: string;
  name: string;
  isActive: boolean;
  baseModelId: OpenWebUiModelIdRef | null;
  allowlistedParams: OpenWebUiAllowlistedSamplingParams;
  /** Redacted provenance only; never secrets. */
  provenance: OpenWebUiModelPresetProvenance;
}

export interface OpenWebUiPromptTemplateProvenance {
  source: typeof SOURCE;
  table: "prompt" | "prompt_history";
  sourceCommand: string;
  userIdRedacted: boolean;
  createdAt: number | null;
  updatedAt: number | null;
  versionId: string | null;
}

export interface OpenWebUiPromptTemplateImport {
  sourceCommand: string;
  command: string;
  name: string;
  content: string;
  /** Traceability only; inert data requiring explicit user review before activation. */
  provenance: OpenWebUiPromptTemplateProvenance;
  requiresUserReviewBeforeActivation: true;
}

export type OpenWebUiPersonaAvatar =
  | { kind: "none" }
  | { kind: "local_upload_ref"; value: string }
  | { kind: "external_url"; value: string };

export interface OpenWebUiPersonaMappingCandidate {
  /** Not an auth identity; explicit user choice required before any persona creation. */
  requiresExplicitUserChoice: true;
  autoCreateAuthUser: false;
  source: typeof SOURCE;
  sourceTable: "user";
  sourceUserId: string;
  displayName: string | null;
  avatar: OpenWebUiPersonaAvatar;
  provenance: { source: typeof SOURCE; table: "user"; sourceUserId: string };
}

export interface OpenWebUiPresetPersonaExtraction {
  modelPresets: OpenWebUiModelPresetImport[];
  promptTemplates: OpenWebUiPromptTemplateImport[];
  /** Optional; null when no safe user profile candidate exists. */
  personaCandidate: OpenWebUiPersonaMappingCandidate | null;
  warnings: string[];
}

export interface ReadOpenWebUiPresetPersonaResult extends OpenWebUiPresetPersonaExtraction {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

export interface ExtractOpenWebUiPresetPersonaOptions {
  /** Include prompt_history rows when present. Default: true. */
  includePromptHistory?: boolean;
  /** Emit persona mapping candidate when a safe user profile exists. Default: true. */
  includePersonaCandidate?: boolean;
}

function tableColumns(db: Database, table: string,): Set<string> {
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info("${table.replace(/"/g, '""',)}")`,).all();
  return new Set(rows.map((r,) => r.name),);
}

function hasTable(db: Database, table: string,): boolean {
  const row = db
    .query<{ name: string }, [string,]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",)
    .get(table,);

  return row?.name === table;
}

function isLocalModelPathId(id: string,): boolean {
  if (id.startsWith("/",) || id.startsWith("~/",) || /^[A-Za-z]:[\\/]/.test(id,)) { return true; }
  if (id.includes("\\",)) { return true; }
  if (/^[a-z]+:\/\//i.test(id,)) { return false; }
  // Local model file ref embedded as a path (exclude known remote registries).
  if (/(^|[\\/])[^\\/]+\.(gguf|bin|safetensors|pt|pth)([?#].*)?$/i.test(id,) && id.includes("/",)) {
    return !/^(hf\.co|huggingface\.co|ollama\.com|ollama\.ai)\//i.test(id,);
  }

  return false;
}

function basenameLike(value: string,): string {
  const normalized = value.replace(/\\/g, "/",).replace(/\/+$/, "",);
  const parts = normalized.split("/",).filter((p,) => p !== "");
  return parts.at(-1,) ?? normalized;
}

/** Redacts home path and strips query/fragment/credentials from http(s) URLs. */
function sanitizeExternalUrl(value: string, homePath?: string | null,): string | null {
  const redacted = redactHomePath(value, homePath,);
  try {
    const url = new URL(redacted,);
    if (url.protocol !== "http:" && url.protocol !== "https:") { return null; }
    url.search = "";
    url.hash = "";
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function sanitizeModelIdRef(id: string, homePath?: string | null,): OpenWebUiModelIdRef {
  const raw = id.trim();
  const redacted = redactHomePath(raw, homePath,);
  if (isLocalModelPathId(raw,) || isLocalModelPathId(redacted,)) {
    const label = basenameLike(raw,) || "local-model";
    return {
      original: `local:${label}`,
      label,
      kind: "local_path",
    };
  }

  return {
    original: redacted,
    label: redacted,
    kind: "ref",
  };
}

function isDeniedRecordKey(key: string,): boolean {
  return DENIED_RECORD_KEY.test(key,) || isDeniedConfigKey(key,);
}

function sanitizeRecordValue(value: unknown, homePath?: string | null, depth = 0,): unknown {
  if (depth > 8) { return null; }
  if (typeof value === "string") { return redactHomePath(value, homePath,); }
  if (typeof value === "number" || typeof value === "boolean" || value === null) { return value; }
  if (Array.isArray(value,)) {
    return value.map((entry,) => sanitizeRecordValue(entry, homePath, depth + 1,));
  }

  if (isRecord(value,)) {
    const out: Record<string, unknown> = {};
    for (const [k, v,] of Object.entries(value,)) {
      if (isDeniedRecordKey(k,)) { continue; }
      out[k] = sanitizeRecordValue(v, homePath, depth + 1,);
    }

    return out;
  }

  return null;
}

function pickAllowlistedSamplingParams(params: unknown,): OpenWebUiAllowlistedSamplingParams {
  if (!isRecord(params,)) { return {}; }
  const out: OpenWebUiAllowlistedSamplingParams = {};
  for (const key of ALLOWLISTED_SAMPLING_PARAMS) {
    const value = params[key];
    if (typeof value === "number" && Number.isFinite(value,)) { out[key] = value; }
  }

  return out;
}

function pickBackendProvenanceParams(
  params: unknown,
  homePath?: string | null,
): Record<string, unknown> | undefined {
  if (!isRecord(params,)) { return undefined; }
  const out: Record<string, unknown> = {};
  for (const key of BACKEND_PROVENANCE_PARAM_KEYS) {
    if (!(key in params)) { continue; }
    const sanitized = sanitizeRecordValue(params[key], homePath, 0,);
    if (sanitized !== undefined) { out[key] = sanitized; }
  }

  return Object.keys(out,).length > 0 ? out : undefined;
}

function pickSafeModelMeta(meta: unknown, homePath?: string | null,): Record<string, unknown> | undefined {
  if (!isRecord(meta,)) { return undefined; }
  const out: Record<string, unknown> = {};
  for (const key of SAFE_MODEL_META_KEYS) {
    if (!(key in meta)) { continue; }
    const value = meta[key];
    if (key === "description") {
      if (typeof value === "string") { out[key] = redactHomePath(value, homePath,); }
      continue;
    }

    if (key === "tags") {
      if (Array.isArray(value,)) {
        out[key] = value
          .filter((v,): v is string => typeof v === "string")
          .map((v,) => redactHomePath(v, homePath,))
          .sort((a, b,) => a.localeCompare(b,));
      }

      continue;
    }

    if (key === "capabilities") {
      if (isRecord(value,)) {
        const caps: Record<string, unknown> = {};
        for (const [capKey, capValue,] of Object.entries(value,).sort(([a,], [b,],) => a.localeCompare(b,))) {
          if (isDeniedRecordKey(capKey,)) { continue; }
          if (
            typeof capValue === "boolean" || typeof capValue === "number" || typeof capValue === "string" ||
            capValue === null
          ) {
            caps[capKey] = typeof capValue === "string" ? redactHomePath(capValue, homePath,) : capValue;
          }
        }

        if (Object.keys(caps,).length > 0) { out[key] = caps; }
      }
    }
  }

  return Object.keys(out,).length > 0 ? out : undefined;
}

interface ModelRow {
  id: string;
  name: string | null;
  base_model_id: string | null;
  meta: string | null;
  params: string | null;
  is_active: number | boolean | null;
}

function readModelRows(db: Database,): ModelRow[] {
  if (!hasTable(db, "model",)) { return []; }
  const cols = tableColumns(db, "model",);
  if (!cols.has("id",)) { return []; }
  const select = [
    "id",
    cols.has("name",) ? "name" : "NULL AS name",
    cols.has("base_model_id",) ? "base_model_id" : "NULL AS base_model_id",
    cols.has("meta",) ? "meta" : "NULL AS meta",
    cols.has("params",) ? "params" : "NULL AS params",
    cols.has("is_active",) ? "is_active" : "NULL AS is_active",
  ].join(", ",);

  return db.query<ModelRow, []>(`SELECT ${select} FROM model ORDER BY id ASC`,).all();
}

interface PromptRow {
  id: string | null;
  command: string | null;
  name: string | null;
  content: string | null;
  user_id: string | null;
  created_at: number | null;
  updated_at: number | null;
  version_id: string | null;
  snapshot: string | null;
}

function readPromptRows(db: Database, table: "prompt" | "prompt_history",): PromptRow[] {
  if (!hasTable(db, table,)) { return []; }
  const cols = tableColumns(db, table,);
  if (!cols.has("command",) && !cols.has("id",) && !cols.has("snapshot",)) { return []; }

  const order = table === "prompt_history"
    ? "ORDER BY COALESCE(command, '') ASC, COALESCE(id, '') ASC"
    : "ORDER BY COALESCE(command, '') ASC";

  const select = [
    cols.has("id",) ? "id" : "NULL AS id",
    cols.has("command",) ? "command" : "NULL AS command",
    cols.has("name",) ? "name" : "NULL AS name",
    cols.has("content",) ? "content" : "NULL AS content",
    cols.has("user_id",) ? "user_id" : "NULL AS user_id",
    cols.has("created_at",) ? "created_at" : "NULL AS created_at",
    cols.has("updated_at",) ? "updated_at" : "NULL AS updated_at",
    cols.has("version_id",) ? "version_id" : "NULL AS version_id",
    cols.has("snapshot",) ? "snapshot" : "NULL AS snapshot",
  ].join(", ",);

  return db.query<PromptRow, []>(`SELECT ${select} FROM "${table}" ${order}`,).all();
}

interface UserRow {
  id: string;
  name: string | null;
  username: string | null;
  profile_image_url: string | null;
}

function readUserRows(db: Database,): UserRow[] {
  if (!hasTable(db, "user",)) { return []; }
  const cols = tableColumns(db, "user",);
  if (!cols.has("id",)) { return []; }
  const select = [
    "id",
    cols.has("name",) ? "name" : "NULL AS name",
    cols.has("username",) ? "username" : "NULL AS username",
    cols.has("profile_image_url",) ? "profile_image_url" : "NULL AS profile_image_url",
  ].join(", ",);

  return db.query<UserRow, []>(`SELECT ${select} FROM user ORDER BY id ASC LIMIT 2`,).all();
}

function normalizeEpoch(value: unknown,): number | null {
  if (typeof value === "number" && Number.isFinite(value,)) { return value; }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value,);
    if (Number.isFinite(n,)) { return n; }
  }

  return null;
}

function snapshotString(snapshot: unknown, key: string,): string | null {
  if (!isRecord(snapshot,)) { return null; }
  const value = snapshot[key];
  return typeof value === "string" ? value : null;
}

function snapshotNumber(snapshot: unknown, key: string,): number | null {
  if (!isRecord(snapshot,)) { return null; }
  return normalizeEpoch(snapshot[key],);
}

function promptRecordFromRow(
  row: PromptRow,
  table: "prompt" | "prompt_history",
  homePath: string | null | undefined,
): OpenWebUiPromptTemplateImport | null {
  const snapshot = typeof row.snapshot === "string"
    ? (() => {
      const parsed = safeJsonParse<unknown>(row.snapshot,);
      return parsed.ok ? parsed.value : null;
    })()
    : null;

  const commandRaw = (typeof row.command === "string" && row.command.trim() !== "" ? row.command : null) ??
    snapshotString(snapshot, "command",);

  if (commandRaw === null) { return null; }

  const nameRaw = (typeof row.name === "string" && row.name.trim() !== "" ? row.name : null) ??
    snapshotString(snapshot, "name",) ??
    commandRaw;

  const contentRaw = (typeof row.content === "string" ? row.content : null) ??
    snapshotString(snapshot, "content",) ??
    "";

  const createdAt = normalizeEpoch(row.created_at,) ?? snapshotNumber(snapshot, "created_at",);
  const updatedAt = normalizeEpoch(row.updated_at,) ?? snapshotNumber(snapshot, "updated_at",);
  const versionIdRaw = (typeof row.version_id === "string" && row.version_id.trim() !== "" ? row.version_id : null) ??
    snapshotString(snapshot, "version_id",);

  const record: OpenWebUiPromptTemplateImport = {
    sourceCommand: redactHomePath(commandRaw, homePath,),
    command: redactHomePath(commandRaw, homePath,),
    name: redactHomePath(nameRaw, homePath,),
    content: redactHomePath(contentRaw, homePath,),
    provenance: {
      source: SOURCE,
      table,
      sourceCommand: redactHomePath(commandRaw, homePath,),
      userIdRedacted: typeof row.user_id === "string" && row.user_id.trim() !== "",
      createdAt,
      updatedAt,
      versionId: versionIdRaw === null ? null : redactHomePath(versionIdRaw, homePath,),
    },
    requiresUserReviewBeforeActivation: true,
  };

  return sanitizeRecordValue(record, homePath, 0,) as OpenWebUiPromptTemplateImport;
}

/**
 * Extract OpenWebUI model presets as non-secret import records.
 * Only allowlisted sampling params are carried; backend-specific keys are kept
 * only as redacted provenance when present.
 */
export function extractOpenWebUiModelPresets(
  db: Database,
  opts: { homePath?: string | null } = {},
): { modelPresets: OpenWebUiModelPresetImport[]; warnings: string[] } {
  const homePath = opts.homePath === undefined ? defaultRedactHomePath() : opts.homePath;
  const rows = readModelRows(db,);
  const warnings: string[] = [];
  const modelPresets: OpenWebUiModelPresetImport[] = [];

  for (const row of rows) {
    if (typeof row.id !== "string" || row.id.trim() === "") { continue; }
    const sourceIdRef = sanitizeModelIdRef(row.id, homePath,);
    const sourceId = sourceIdRef.original;
    const nameRaw = typeof row.name === "string" && row.name.trim() !== "" ? row.name : row.id;
    const name = redactHomePath(
      isLocalModelPathId(nameRaw,) ? basenameLike(nameRaw,) : nameRaw,
      homePath,
    );

    const params = typeof row.params === "string"
      ? (() => {
        const parsed = safeJsonParse<unknown>(row.params,);
        return parsed.ok ? parsed.value : null;
      })()
      : null;

    const meta = typeof row.meta === "string"
      ? (() => {
        const parsed = safeJsonParse<unknown>(row.meta,);
        return parsed.ok ? parsed.value : null;
      })()
      : null;

    const baseModelId = typeof row.base_model_id === "string" && row.base_model_id.trim() !== ""
      ? sanitizeModelIdRef(row.base_model_id, homePath,)
      : null;

    const allowlistedParams = pickAllowlistedSamplingParams(params,);
    const backendParams = pickBackendProvenanceParams(params, homePath,);
    const safeMeta = pickSafeModelMeta(meta, homePath,);

    const provenance: OpenWebUiModelPresetProvenance = {
      source: SOURCE,
      table: "model",
      sourceId,
      ...(backendParams ? { backendParams, } : {}),
      ...(safeMeta ? { meta: safeMeta, } : {}),
    };

    const record: OpenWebUiModelPresetImport = {
      sourceId,
      name,
      isActive: row.is_active === true || row.is_active === 1,
      baseModelId,
      allowlistedParams,
      provenance,
    };

    modelPresets.push(sanitizeRecordValue(record, homePath, 0,) as OpenWebUiModelPresetImport,);
  }

  modelPresets.sort((a, b,) => a.sourceId.localeCompare(b.sourceId,) || a.name.localeCompare(b.name,));

  if (modelPresets.length === 0 && !hasTable(db, "model",)) {
    warnings.push("OpenWebUI source has no model table; no model presets imported.",);
  }

  return { modelPresets, warnings, };
}

/**
 * Extract OpenWebUI prompt command templates as inert import records.
 * No activation side effects; records require explicit user review before activation.
 */
export function extractOpenWebUiPromptTemplates(
  db: Database,
  opts: { homePath?: string | null; includePromptHistory?: boolean } = {},
): { promptTemplates: OpenWebUiPromptTemplateImport[]; warnings: string[] } {
  const homePath = opts.homePath === undefined ? defaultRedactHomePath() : opts.homePath;
  const includePromptHistory = opts.includePromptHistory ?? true;
  const warnings: string[] = [];
  const promptTemplates: OpenWebUiPromptTemplateImport[] = [];

  for (const row of readPromptRows(db, "prompt",)) {
    const rec = promptRecordFromRow(row, "prompt", homePath,);
    if (rec) { promptTemplates.push(rec,); }
  }

  if (includePromptHistory) {
    for (const row of readPromptRows(db, "prompt_history",)) {
      const rec = promptRecordFromRow(row, "prompt_history", homePath,);
      if (rec) { promptTemplates.push(rec,); }
    }
  }

  promptTemplates.sort((a, b,) =>
    a.command.localeCompare(b.command,) ||
    a.provenance.table.localeCompare(b.provenance.table,) ||
    (a.provenance.createdAt ?? Number.POSITIVE_INFINITY) - (b.provenance.createdAt ?? Number.POSITIVE_INFINITY) ||
    a.content.localeCompare(b.content,)
  );

  if (promptTemplates.length === 0 && !hasTable(db, "prompt",) && !hasTable(db, "prompt_history",)) {
    warnings.push("OpenWebUI source has no prompt tables; no prompt templates imported.",);
  }

  return { promptTemplates, warnings, };
}

function sanitizeAvatar(
  profileImageUrl: string | null,
  homePath: string | null | undefined,
): OpenWebUiPersonaAvatar {
  if (typeof profileImageUrl !== "string" || profileImageUrl.trim() === "") { return { kind: "none", }; }
  const raw = profileImageUrl.trim();
  if (raw.startsWith("data:",)) { return { kind: "none", }; }

  const redacted = redactHomePath(raw, homePath,);
  if (isLocalModelPathId(redacted,) || redacted.startsWith("file:",)) {
    const label = basenameLike(redacted.replace(/^file:\/\//, "",),);
    return label ? { kind: "local_upload_ref", value: label, } : { kind: "none", };
  }

  const safeUrl = sanitizeExternalUrl(raw, homePath,);
  if (safeUrl) { return { kind: "external_url", value: safeUrl, }; }

  // Non-URL/non-path reference (e.g. internal upload id/filename): keep basename only.
  const label = basenameLike(redacted,);
  if (!label || label === "." || label === "~") { return { kind: "none", }; }
  return { kind: "local_upload_ref", value: label, };
}

/**
 * Extract an optional owner persona/profile mapping candidate.
 * Never creates an auth user and never emits secrets.
 */
export function extractOpenWebUiPersonaMappingCandidate(
  db: Database,
  opts: { homePath?: string | null } = {},
): { personaCandidate: OpenWebUiPersonaMappingCandidate | null; warnings: string[] } {
  const homePath = opts.homePath === undefined ? defaultRedactHomePath() : opts.homePath;
  const warnings: string[] = [];
  const rows = readUserRows(db,);
  const row = rows[0];
  if (!row) {
    if (!hasTable(db, "user",)) {
      warnings.push("OpenWebUI source has no user table; no persona mapping candidate emitted.",);
    }

    return { personaCandidate: null, warnings, };
  }

  if (rows.length > 1) {
    warnings.push(
      "Multiple OpenWebUI users found; using the first user row deterministically for optional persona mapping.",
    );
  }

  const displayNameRaw = (typeof row.name === "string" && row.name.trim() !== "" ? row.name : null) ??
    (typeof row.username === "string" && row.username.trim() !== "" ? row.username : null);

  const displayName = displayNameRaw === null ? null : redactHomePath(displayNameRaw, homePath,);
  const avatar = sanitizeAvatar(row.profile_image_url, homePath,);

  if (displayName === null && avatar.kind === "none") {
    warnings.push("OpenWebUI user row has no safe display name/avatar; no persona mapping candidate emitted.",);
    return { personaCandidate: null, warnings, };
  }

  const candidate: OpenWebUiPersonaMappingCandidate = {
    requiresExplicitUserChoice: true,
    autoCreateAuthUser: false,
    source: SOURCE,
    sourceTable: "user",
    sourceUserId: redactHomePath(String(row.id,), homePath,),
    displayName,
    avatar,
    provenance: {
      source: SOURCE,
      table: "user",
      sourceUserId: redactHomePath(String(row.id,), homePath,),
    },
  };

  return {
    personaCandidate: sanitizeRecordValue(candidate, homePath, 0,) as OpenWebUiPersonaMappingCandidate,
    warnings,
  };
}

/**
 * Extract model presets, prompt templates, and optional persona mapping candidate
 * from a read-only OpenWebUI DB snapshot.
 */
export function extractOpenWebUiPresetPersonaData(
  db: Database,
  opts: ExtractOpenWebUiPresetPersonaOptions & { homePath?: string | null } = {},
): OpenWebUiPresetPersonaExtraction {
  const homePath = opts.homePath === undefined ? defaultRedactHomePath() : opts.homePath;
  const model = extractOpenWebUiModelPresets(db, { homePath, },);
  const prompts = extractOpenWebUiPromptTemplates(db, {
    homePath,
    includePromptHistory: opts.includePromptHistory,
  },);

  const persona = opts.includePersonaCandidate === false
    ? { personaCandidate: null, warnings: [] as string[], }
    : extractOpenWebUiPersonaMappingCandidate(db, { homePath, },);

  const warnings = [...model.warnings, ...prompts.warnings, ...persona.warnings,].map((w,) =>
    redactHomePath(w, homePath,)
  );

  return {
    modelPresets: model.modelPresets,
    promptTemplates: prompts.promptTemplates,
    personaCandidate: persona.personaCandidate,
    warnings,
  };
}

/**
 * Snapshot an OpenWebUI source and extract preset/prompt/persona mapping data.
 * Caller owns cleanup().
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or database open/read fails.
 */
export function readOpenWebUiPresetPersonaData(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions & ExtractOpenWebUiPresetPersonaOptions = {},
): ReadOpenWebUiPresetPersonaResult {
  const snapshot = snapshotOpenWebUiDb(sourceRootInput, { tmpDir: opts.tmpDir, },);
  try {
    const db = openReadOnlySqlite(snapshot.snapshotPath,);
    try {
      const schema = detectOpenWebUiSchema(db,);
      const counts = collectOpenWebUiCounts(db, schema.tablesPresent,);
      const extraction = extractOpenWebUiPresetPersonaData(db, {
        homePath: opts.redactHomePath === undefined ? defaultRedactHomePath() : opts.redactHomePath,
        includePromptHistory: opts.includePromptHistory,
        includePersonaCandidate: opts.includePersonaCandidate,
      },);

      const manifest: OpenWebUiSourceManifest = {
        sourceRoot: snapshot.sourceRoot,
        dbSnapshotPath: snapshot.snapshotPath,
        alembicVersion: schema.alembicVersion,
        tablesPresent: schema.tablesPresent,
        counts,
        warnings: [...snapshot.warnings, ...schema.warnings,],
        features: schema.features,
        skippedSecrets: countOpenWebUiSkippedSecrets(db,),
      };

      const redactionHome = opts.redactHomePath === undefined ? defaultRedactHomePath() : opts.redactHomePath;
      const redacted = redactManifestPaths(manifest, redactionHome,);
      redacted.warnings = redacted.warnings.map((w,) => redactHomePath(w, redactionHome,));

      return {
        ...extraction,
        manifest: redacted,
        sourceRoot: snapshot.sourceRoot,
        snapshotPath: snapshot.snapshotPath,
        cleanup: snapshot.cleanup,
      };
    } finally {
      db.close();
    }
  } catch (err) {
    snapshot.cleanup();
    throw err;
  }
}
