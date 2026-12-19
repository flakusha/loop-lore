// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Sandbox file-tree fetch + row shaping for the Harness tab (approach C,
 * epic-browser-editor-support).
 *
 * Split from `admin-harness.ts` like `admin-harness-detail.ts` to keep that
 * file under the 250L ceiling. The endpoint is read-only — the editor owns
 * writes — so this module only GETs one directory level at a time and shapes
 * the entries into table rows; opening happens via the approach-A `editorUrl`
 * helper against the server-seeded `__EDITOR_FILE_ROOT__`.
 */
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { editorUrl, joinEditorPath, } from "../open-in-editor";
import { harnessFailure, harnessThrownMessage, JSON_HEADERS, log, RUNS_URL, } from "./admin-harness-detail";
import { HarnessSandboxFileReadNullable, HarnessSandboxFilesNullable, } from "./admin-harness-schema";
import { t, } from "./i18n";
import { parseOr, } from "./validation";

/** One entry of the `/files` response (mirrors the wire shape). */
export interface SandboxEntry {
  name: string;
  path: string;
  type: "file" | "dir";
  size: number;
  mtimeMs: number;
}

/** The `/files` response body (mirrors the wire shape). */
export interface SandboxFilesBody {
  root: string;
  path: string;
  entries: SandboxEntry[];
}

/** One rendered tree row: the entry plus the pre-formatted size cell. */
export interface SandboxFileRow extends SandboxEntry {
  sizeLabel: string;
}

/**
 * Format a byte count for a table cell (dirs are listed with size 0).
 * @param bytes - file size in bytes.
 * @returns compact human string, e.g. `12 B` / `3.4 KB`.
 */
export function formatBytes(bytes: number,): string {
  if (!Number.isFinite(bytes,) || bytes < 0) { return "\u2014"; }
  if (bytes < 1024) { return `${bytes} B`; }
  const units = ["KB", "MB", "GB", "TB",];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit++;
  } while (value >= 1024 && unit < units.length - 1);

  return `${value.toFixed(1,)} ${units[unit]}`;
}

/**
 * Shape the wire entries into table rows.
 * @param body - decoded `/files` body.
 * @returns rows with pre-formatted sizes, so markup does no formatting.
 */
export function buildFileRows(body: SandboxFilesBody,): SandboxFileRow[] {
  return body.entries.map((entry,) => ({ ...entry, sizeLabel: formatBytes(entry.size,), }));
}

/**
 * The seeded editor file root, or `""` when the server did not enable
 * open-in-editor (the same gate approach-A anchors use).
 * @returns the absolute root, or `""` when links must stay hidden.
 */
export function editorFileRoot(): string {
  const seeded = (globalThis as { __EDITOR_FILE_ROOT__?: unknown }).__EDITOR_FILE_ROOT__;
  return typeof seeded === "string" ? seeded : "";
}

/**
 * Build the open-in-editor URI for one sandbox entry.
 * @param fileRoot - absolute editor root (server-seeded).
 * @param sandboxRoot - repo-relative sandbox root from the `/files` body.
 * @param entryPath - entry path relative to the sandbox root.
 * @returns the editor URI (`""` when open-in-editor is unavailable).
 */
export function sandboxEditorHref(fileRoot: string, sandboxRoot: string, entryPath: string,): string {
  if (!fileRoot) { return ""; }
  return editorUrl({ path: joinEditorPath(fileRoot, `${sandboxRoot}/${entryPath}`,), },);
}

/**
 * Viewer state machine for one sandbox file read. `binary`, `not-found` and
 * `refused` are the server's distinct refusal classes (binary sniff, missing
 * run/sandbox/file, every other refusal); `error` is a transport/shape failure
 * that never reached a refusal decision.
 */
export type SandboxFileViewStatus = "idle" | "loading" | "ready" | "binary" | "not-found" | "refused" | "error";

/** The terminal failure states of {@link SandboxFileViewStatus}. */
export type SandboxFileViewFailure = Exclude<SandboxFileViewStatus, "idle" | "loading" | "ready">;

/**
 * Classify one failed `/file` read into its viewer state. The server names the
 * refusal kind in its error message (`Sandbox file read refused (<kind>)`),
 * and missing things answer 404, so both signals are consulted.
 * @param status - HTTP status of the failure, or 0 when no answer arrived
 * @param message - server error message (may be "")
 * @returns {SandboxFileViewFailure}
 */
export function classifySandboxFileRead(status: number, message: string,): SandboxFileViewFailure {
  if (message.includes("binary",)) { return "binary"; }
  if (status === 404) { return "not-found"; }
  if (!status) { return "error"; }
  return "refused";
}

/**
 * The i18n key for a viewer failure state's message.
 * @param status - terminal failure state
 * @returns {string} translation key
 */
export function sandboxFileViewErrorKey(status: SandboxFileViewFailure,): string {
  switch (status) {
    case "binary":
      return "harness.fileViewBinary";
    case "not-found":
      return "harness.fileViewNotFound";
    case "refused":
      return "harness.fileViewRefused";
    case "error":
      return "harness.fileReadError";
  }
}

/** The slice of tab state the tree view touches. */
export interface HarnessFilesState {
  harnessRunId: string;
  harnessFilesOpen: boolean;
  loadingHarnessFiles: boolean;
  harnessFilesError: string;
  harnessFilesRoot: string;
  harnessFilesPath: string;
  harnessFileRows: SandboxFileRow[];
  harnessFileViewStatus: SandboxFileViewStatus;
  harnessFileViewPath: string;
  harnessFileViewText: string;
  harnessFileViewTruncated: boolean;
  harnessFileViewError: string;
}

/**
 * Fetch one directory level of the run's sandbox tree into the tab state.
 * A stale response (the user switched runs mid-flight) is discarded, mirroring
 * the detail view's guard.
 * @param state - live tab state (mutated in place).
 * @param runId - the run whose sandbox is listed.
 * @param relPath - subdirectory to list; `""` lists the root.
 * @returns {Promise<void>}
 */
export async function loadHarnessFiles(state: HarnessFilesState, runId: string, relPath: string,): Promise<void> {
  state.harnessFilesOpen = true;
  state.loadingHarnessFiles = true;
  state.harnessFilesError = "";
  try {
    const query = relPath === "" ? "" : `?path=${encodeURIComponent(relPath,)}`;
    const res = await apiFetch(`${RUNS_URL}/${encodeURIComponent(runId,)}/files${query}`, JSON_HEADERS,);
    if (state.harnessRunId !== runId) { return; }
    const failure = await harnessFailure(res, "harness.filesError",);
    if (state.harnessRunId !== runId) { return; }
    if (failure !== null) {
      state.harnessFilesError = failure;
      return;
    }

    const data = parseOr(HarnessSandboxFilesNullable, await safeResponseJson(res,), null, () => {
      showToast("error", t("harness.errorShape",),);
    },);

    if (state.harnessRunId !== runId) { return; }
    if (data === null) {
      state.harnessFilesError = t("harness.filesError",);
      return;
    }

    state.harnessFilesRoot = data.root;
    state.harnessFilesPath = data.path;
    state.harnessFileRows = buildFileRows(data,);
  } catch (error) {
    if (state.harnessRunId !== runId) { return; }
    log.warn("Harness sandbox file listing failed", { error: String(error,), },);
    state.harnessFilesError = harnessThrownMessage(error, "harness.filesError",);
  } finally {
    if (state.harnessRunId === runId) { state.loadingHarnessFiles = false; }
  }
}

/** Reset the file viewer to its idle state (no file open). @param state - live tab state (mutated in place). */
export function resetHarnessFileView(state: HarnessFilesState,): void {
  state.harnessFileViewStatus = "idle";
  state.harnessFileViewPath = "";
  state.harnessFileViewText = "";
  state.harnessFileViewTruncated = false;
  state.harnessFileViewError = "";
}

/**
 * Fetch one sandbox file's text into the viewer state. A response for a run
 * (or file) the user has since moved away from is discarded, mirroring the
 * detail/tree guards, so a late read never overwrites the current view.
 * @param state - live tab state (mutated in place).
 * @param runId - the run whose sandbox holds the file.
 * @param relPath - file path relative to the sandbox root.
 * @returns {Promise<void>}
 */
export async function loadHarnessFile(state: HarnessFilesState, runId: string, relPath: string,): Promise<void> {
  if (state.harnessRunId !== runId) { return; }
  state.harnessFileViewStatus = "loading";
  state.harnessFileViewPath = relPath;
  state.harnessFileViewText = "";
  state.harnessFileViewTruncated = false;
  state.harnessFileViewError = "";
  const stale = (): boolean => state.harnessRunId !== runId || state.harnessFileViewPath !== relPath;
  try {
    const res = await apiFetch(
      `${RUNS_URL}/${encodeURIComponent(runId,)}/file?path=${encodeURIComponent(relPath,)}`,
      JSON_HEADERS,
    );

    if (stale()) { return; }
    const failure = await harnessFailure(res, "harness.fileReadError",);
    if (stale()) { return; }
    if (failure !== null) {
      const status = classifySandboxFileRead(res.status, failure,);
      state.harnessFileViewStatus = status;
      state.harnessFileViewError = t(sandboxFileViewErrorKey(status,),);
      return;
    }

    const data = parseOr(HarnessSandboxFileReadNullable, await safeResponseJson(res,), null, () => {
      showToast("error", t("harness.errorShape",),);
    },);

    if (stale()) { return; }
    if (data === null) {
      state.harnessFileViewStatus = "error";
      state.harnessFileViewError = t("harness.fileReadError",);
      return;
    }

    state.harnessFileViewStatus = "ready";
    state.harnessFileViewPath = data.path;
    state.harnessFileViewText = data.text;
    state.harnessFileViewTruncated = data.truncated;
  } catch (error) {
    if (stale()) { return; }
    log.warn("Harness sandbox file read failed", { error: String(error,), },);
    const httpStatus = (error as { status?: number } | null)?.status ?? 0;
    const status = classifySandboxFileRead(httpStatus, getThrownErrorMessage(error, "",),);
    state.harnessFileViewStatus = status;
    state.harnessFileViewError = status === "error"
      ? harnessThrownMessage(error, "harness.fileReadError",)
      : t(sandboxFileViewErrorKey(status,),);
  }
}
