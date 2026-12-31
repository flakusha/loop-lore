// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * External harness transcript sources for the Harness tab.
 *
 * Consumes the admin-gated transcript routes (sources, sessions, preview,
 * import, import status). Owns its own error channel like the models
 * slice: a refusal shows in this section and never blanks the tab. 503
 * (integration disabled) reads as "not enabled", 403 as forbidden, via
 * `harnessThrownMessage`; an empty source list renders its empty state.
 */
import { safeJsonStringify, } from "../../utils";
import { harnessThrownMessage, JSON_HEADERS, log, } from "./admin-harness-detail";
import { formatRunTs, textOrDash, } from "./admin-harness-format";
import { t, } from "./i18n";

/** `GET /api/v1/harness/transcripts/sources` */
export const TRANSCRIPT_SOURCES_URL = "/api/v1/harness/transcripts/sources";
/** `GET /api/v1/harness/transcripts/sessions?source=` */
export const TRANSCRIPT_SESSIONS_URL = "/api/v1/harness/transcripts/sessions";
/** `POST /api/v1/harness/transcripts/preview` */
export const TRANSCRIPT_PREVIEW_URL = "/api/v1/harness/transcripts/preview";
/** `POST /api/v1/harness/transcripts/import` */
export const TRANSCRIPT_IMPORT_URL = "/api/v1/harness/transcripts/import";
/** `GET /api/v1/harness/transcripts/imports/:id` */
export const TRANSCRIPT_IMPORTS_URL = "/api/v1/harness/transcripts/imports";

/** One configured transcript source, pre-formatted for the picker. */
export interface HarnessTranscriptSourceRow {
  kind: string;
  enabled: boolean;
  available: boolean;
  rootCount: number;
  label: string;
}

/** One discovered external session, pre-formatted for the table. */
export interface HarnessTranscriptSessionRow {
  key: string;
  locator: string;
  sessionId: string;
  workspacePath: string;
  format: string;
  startedAt: string;
  updatedAt: string;
  sizeBytes: string;
}

/** The slice of tab state this module owns. */
export interface HarnessTranscriptsState {
  harnessTranscriptSources: HarnessTranscriptSourceRow[];
  harnessTranscriptSourceKind: string;
  harnessTranscriptSessions: HarnessTranscriptSessionRow[];
  harnessTranscriptSearch: string;
  harnessTranscriptPreviewLines: string[];
  harnessTranscriptPreviewTitle: string;
  harnessImportId: string;
  harnessImportStatus: string;
  loadingHarnessTranscripts: boolean;
  harnessTranscriptsError: string;
  loadHarnessTranscripts(): Promise<void>;
  loadHarnessTranscriptSessions(): Promise<void>;
  harnessFilteredTranscriptSessions(): HarnessTranscriptSessionRow[];
  previewHarnessTranscript(row: HarnessTranscriptSessionRow,): Promise<void>;
  importHarnessTranscript(row: HarnessTranscriptSessionRow,): Promise<void>;
  loadHarnessTranscriptImport(): Promise<void>;
}

const PREVIEW_TEXT_CAP = 500;

function asRecord(value: unknown,): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : {};
}

function asRecords(value: unknown,): Record<string, unknown>[] {
  return Array.isArray(value,) ? value.map(asRecord,) : [];
}

function asString(value: unknown, fallback = "",): string {
  return typeof value === "string" ? value : fallback;
}

function truncate(text: string, cap = PREVIEW_TEXT_CAP,): string {
  return text.length > cap ? `${text.slice(0, cap,)}…` : text;
}

/** Shape the sources body into picker rows. */
export function buildTranscriptSourceRows(body: unknown,): HarnessTranscriptSourceRow[] {
  return asRecords(asRecord(body,).sources,).map((src,) => ({
    kind: asString(src.kind,),
    enabled: src.enabled === true,
    available: src.available === true,
    rootCount: typeof src.rootCount === "number" ? src.rootCount : 0,
    label: `${asString(src.kind, "?",)} · ${
      src.available === true ? t("harness.transcripts.available",) : t("harness.transcripts.unavailable",)
    } (${typeof src.rootCount === "number" ? src.rootCount : 0})`,
  })).filter((row,) => row.kind.length > 0);
}

/** Shape the sessions body into table rows. */
export function buildTranscriptSessionRows(body: unknown,): HarnessTranscriptSessionRow[] {
  return asRecords(asRecord(body,).sessions,).map((s,) => {
    const locator = asString(s.locator,);
    const sessionId = asString(s.sessionId,);
    return {
      key: `${locator}\n${sessionId}`,
      locator,
      sessionId: textOrDash(sessionId || null,),
      workspacePath: textOrDash(asString(s.workspacePath,) || null,),
      format: textOrDash(asString(s.format,) || null,),
      startedAt: typeof s.startedAt === "string" && s.startedAt ? formatRunTs(s.startedAt,) : "\u2014",
      updatedAt: typeof s.updatedAt === "string" && s.updatedAt ? formatRunTs(s.updatedAt,) : "\u2014",
      sizeBytes: typeof s.sizeBytes === "number" ? String(s.sizeBytes,) : "\u2014",
    };
  },);
}

/** Client-side text filter over the loaded session rows (no search route). */
export function filterTranscriptSessions(
  rows: HarnessTranscriptSessionRow[],
  search: string,
): HarnessTranscriptSessionRow[] {
  const needle = search.trim().toLowerCase();
  if (!needle) { return rows; }
  return rows.filter((row,) =>
    `${row.locator} ${row.sessionId} ${row.workspacePath} ${row.format}`.toLowerCase().includes(needle,)
  );
}

/** Render a preview body as plain lines: header, then per-turn text/tool counts. */
export function buildPreviewLines(body: unknown,): string[] {
  const preview = asRecord(body,);
  const source = asRecord(preview.source,);
  const lines: string[] = [];
  const title = [asString(source.kind,), asString(source.sessionId,) || asString(source.locator,),]
    .filter(Boolean,)
    .join(" · ",);

  if (title) { lines.push(title,); }

  for (const turn of asRecords(preview.turns,)) {
    const meta = [asString(turn.timestamp,), asString(turn.model,), asString(turn.rawType,),]
      .filter(Boolean,)
      .join(" · ",);

    const text = truncate(asString(turn.text,),);
    const thinking = (Array.isArray(turn.thinking,) ? turn.thinking : [])
      .filter((part,): part is string => typeof part === "string")
      .join("",);

    const calls = Array.isArray(turn.toolCalls,) ? turn.toolCalls.length : 0;
    const results = Array.isArray(turn.toolResults,) ? turn.toolResults.length : 0;

    if (meta) { lines.push(`— ${meta}`,); }
    if (text) { lines.push(text,); }
    if (thinking.trim()) { lines.push(truncate(thinking,),); }
    if (calls > 0 || results > 0) {
      lines.push(t("harness.transcripts.turnTools", { calls: String(calls,), results: String(results,), },),);
    }
  }

  return lines;
}

function sessionBody(state: HarnessTranscriptsState, row: HarnessTranscriptSessionRow,): Record<string, unknown> {
  const sessionId = row.sessionId === "\u2014" ? "" : row.sessionId;
  return {
    source: state.harnessTranscriptSourceKind,
    locator: row.locator,
    ...(sessionId ? { sessionId, } : {}),
  };
}

async function postJson(url: string, body: Record<string, unknown>,): Promise<unknown> {
  const encoded = safeJsonStringify(body,);
  const res = await apiFetch(url, { ...JSON_HEADERS, method: "POST", body: encoded.ok ? encoded.value : "{}", },);
  return res.json() as Promise<unknown>;
}

/**
 * The Alpine-facing slice, spread into `adminHarness`.
 * Every refusal lands in `harnessTranscriptsError`; never throws.
 */
export const harnessTranscripts = {
  harnessTranscriptSources: [] as HarnessTranscriptSourceRow[],
  harnessTranscriptSourceKind: "",
  harnessTranscriptSessions: [] as HarnessTranscriptSessionRow[],
  harnessTranscriptSearch: "",
  harnessTranscriptPreviewLines: [] as string[],
  harnessTranscriptPreviewTitle: "",
  harnessImportId: "",
  harnessImportStatus: "",
  loadingHarnessTranscripts: false,
  harnessTranscriptsError: "",

  /** Load sources, select the first usable kind, then its sessions. */
  async loadHarnessTranscripts(this: HarnessTranscriptsState,): Promise<void> {
    this.loadingHarnessTranscripts = true;
    this.harnessTranscriptsError = "";
    try {
      const res = await apiFetch(TRANSCRIPT_SOURCES_URL, JSON_HEADERS,);
      const rows = buildTranscriptSourceRows(await res.json(),);
      this.harnessTranscriptSources = rows;
      const usable = rows.find((row,) => row.enabled && row.available) ?? rows[0];
      this.harnessTranscriptSourceKind = usable?.kind ?? "";
      if (this.harnessTranscriptSourceKind) {
        await this.loadHarnessTranscriptSessions();
      }
    } catch (error) {
      log.warn("Harness transcript sources request failed", { error: String(error,), },);
      this.harnessTranscriptSources = [];
      this.harnessTranscriptsError = harnessThrownMessage(error, "harness.transcripts.errorLoad",);
    } finally {
      this.loadingHarnessTranscripts = false;
    }
  },

  /** Load sessions for the selected source kind. */
  async loadHarnessTranscriptSessions(this: HarnessTranscriptsState,): Promise<void> {
    if (!this.harnessTranscriptSourceKind) { return; }
    this.harnessTranscriptsError = "";
    try {
      const url = `${TRANSCRIPT_SESSIONS_URL}?source=${
        encodeURIComponent(this.harnessTranscriptSourceKind,)
      }&limit=100`;

      const res = await apiFetch(url, JSON_HEADERS,);
      this.harnessTranscriptSessions = buildTranscriptSessionRows(await res.json(),);
    } catch (error) {
      log.warn("Harness transcript sessions request failed", { error: String(error,), },);
      this.harnessTranscriptSessions = [];
      this.harnessTranscriptsError = harnessThrownMessage(error, "harness.transcripts.errorLoad",);
    }
  },

  /** Sessions after the client-side search filter. */
  harnessFilteredTranscriptSessions(this: HarnessTranscriptsState,): HarnessTranscriptSessionRow[] {
    return filterTranscriptSessions(this.harnessTranscriptSessions, this.harnessTranscriptSearch,);
  },

  /** Preview one session (redacted server-side) into plain lines. */
  async previewHarnessTranscript(this: HarnessTranscriptsState, row: HarnessTranscriptSessionRow,): Promise<void> {
    this.harnessTranscriptsError = "";
    try {
      const body = await postJson(TRANSCRIPT_PREVIEW_URL, sessionBody(this, row,),);
      this.harnessTranscriptPreviewLines = buildPreviewLines(body,);
      this.harnessTranscriptPreviewTitle = row.sessionId !== "\u2014" ? row.sessionId : row.locator;
    } catch (error) {
      log.warn("Harness transcript preview failed", { error: String(error,), },);
      this.harnessTranscriptPreviewLines = [];
      this.harnessTranscriptsError = harnessThrownMessage(error, "harness.transcripts.errorPreview",);
    }
  },

  /** Import one session explicitly; record the stored import id for lookup. */
  async importHarnessTranscript(this: HarnessTranscriptsState, row: HarnessTranscriptSessionRow,): Promise<void> {
    this.harnessTranscriptsError = "";
    this.harnessImportStatus = "";
    try {
      const body = asRecord(await postJson(TRANSCRIPT_IMPORT_URL, sessionBody(this, row,),),);
      const imported = asRecord(body.imported,);
      const id = asString(imported.id,);
      if (id) { this.harnessImportId = id; }
      this.harnessImportStatus = body.deduped === true
        ? t("harness.transcripts.deduped", { id, },)
        : t("harness.transcripts.imported", { id, },);
    } catch (error) {
      log.warn("Harness transcript import failed", { error: String(error,), },);
      this.harnessImportStatus = "";
      this.harnessTranscriptsError = harnessThrownMessage(error, "harness.transcripts.errorImport",);
    }
  },

  /** Look up a stored import by id and render its status line. */
  async loadHarnessTranscriptImport(this: HarnessTranscriptsState,): Promise<void> {
    const id = this.harnessImportId.trim();
    if (!id) { return; }
    this.harnessTranscriptsError = "";
    try {
      const res = await apiFetch(`${TRANSCRIPT_IMPORTS_URL}/${encodeURIComponent(id,)}`, JSON_HEADERS,);
      const body = asRecord(await res.json(),);
      const item = asRecord(body.import,);
      const kind = textOrDash(asString(item.sourceKind,) || null,);
      const turns = typeof item.turnCount === "number" ? String(item.turnCount,) : "\u2014";
      this.harnessImportStatus = t("harness.transcripts.importStatus", { id, kind, turns, },);
    } catch (error) {
      log.warn("Harness transcript import lookup failed", { error: String(error,), },);
      this.harnessImportStatus = "";
      this.harnessTranscriptsError = harnessThrownMessage(error, "harness.transcripts.errorImport",);
    }
  },
};
