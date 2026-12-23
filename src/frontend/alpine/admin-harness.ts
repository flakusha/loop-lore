// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 445
/**
 * Harness tab state (admin.html) — agent-harness run history + telemetry.
 *
 * Consumes three read-only endpoints: `/api/v1/harness/runs`, `/runs/:runId`,
 * `/api/v1/harness/stats`. All are admin-authenticated, so a 403 is a real
 * outcome to render rather than an error to swallow — `harnessError` carries
 * a translated message and the tab shows it instead of an empty table.
 *
 * State + fetch only; the row shaping lives in `./admin-harness-rows` so the
 * template binds pre-formatted values and markup does no formatting.
 *
 * Growth rule: this module is at its `size-allow: 440` budget. Do not expand
 * it. Further harness state belongs in `admin-harness-settings.ts` or a new
 * `admin-harness-*.ts` slice module; split this module only if unavoidable.
 */
import { escapeHtml, } from "../html-escape";
import {
  harnessFailure,
  harnessTabLoadError,
  JSON_HEADERS,
  loadHarnessDetail,
  log,
  RUNS_URL,
} from "./admin-harness-detail";
import { harnessEscalations, } from "./admin-harness-escalations";
import {
  editorFileRoot,
  loadHarnessFile,
  loadHarnessFiles,
  resetHarnessFileView,
  sandboxEditorHref,
  type SandboxFileRow,
  type SandboxFileViewStatus,
} from "./admin-harness-files";
import { harnessModels, MODELS_URL, } from "./admin-harness-models";
import { harnessPermissions, } from "./admin-harness-permissions";
import { harnessReports, } from "./admin-harness-reports";
import {
  buildGapRows,
  buildModelRows,
  buildRunRows,
  buildRunsQuery,
  buildStatCards,
  EMPTY_STATS,
  filterHarnessRuns,
  type HarnessDetailView,
  type HarnessGapRow,
  type HarnessModelRow,
  type HarnessRunRow,
  type HarnessRunSummary,
  type HarnessStatCard,
} from "./admin-harness-rows";
import {
  HarnessRunsResponse,
  HarnessStatsSchema,
} from "./admin-harness-schema";
import {
  applyHarnessSettings,
  cancelHarnessProfileDelete,
  closeHarnessProfileForm,
  confirmHarnessAck,
  confirmHarnessProfileDelete,
  declineHarnessAck,
  type HarnessProfileRow,
  type HarnessUseRow,
  loadHarnessSettings,
  onHarnessToggle,
  openHarnessProfileAdd,
  openHarnessProfileEdit,
  repoAccessAdminSlice,
  requestHarnessProfileDelete,
  saveHarnessProfileForm,
  toggleHarnessUse,
} from "./admin-harness-settings";
import { harnessUsage, } from "./admin-harness-usage";
import { t, } from "./i18n";
import { parseOr, } from "./validation";

import { safeResponseJson, } from "../../utils";

import { harnessProjects, } from "./admin-harness-projects";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 445
/**
 * Harness tab state (admin.html) — agent-harness run history + telemetry.
 *
 * `/api/v1/harness/stats`. All are admin-authenticated, so a 403 is a real
 * outcome to render rather than an error to swallow — `harnessError` carries
 * a translated message and the tab shows it instead of an empty table.
 *
 * State + fetch only; the row shaping lives in `./admin-harness-rows` so the
 * template binds pre-formatted values and markup does no formatting.
 *
 * Growth rule: this module is at its `size-allow: 440` budget. Do not expand
 * it. Further harness state belongs in `admin-harness-settings.ts` or a new
 * `admin-harness-*.ts` slice module; split this module only if unavoidable.
 */

const STATS_URL = "/api/v1/harness/stats";
/** Page size requested from `/runs`; the endpoint applies its own cap. */
const RUNS_LIMIT = 50;

/** Aggregate run row consumed by the Harness grading panel. */
interface HarnessGradingRunRow {
  kind: string;
  status: string;
  rubricVersion: string;
  windowStart: string;
  windowEnd: string;
  startedAt: string;
  finishedAt: string;
  stats: {
    observations: number | null;
    skipped: number | null;
    groups: number | null;
    characteristics: number | null;
  };
}

/** Rendered cell: missing values are "unknown", never zero. */
function gradingCell(value: string | number | null,): string {
  return escapeHtml(value === null || value === "" ? "unknown" : String(value,),);
}

/**
 * Escape-safe grading-run markup for the existing Harness tab.
 * @param opts - current aggregate run state
 * @returns HTML using the repo's admin stat-card/admin-table classes
 */
export function renderHarnessGradingPanel(opts: {
  runs: HarnessGradingRunRow[];
  truncated: boolean;
},): string {
  const completed = opts.runs.filter((r,) => r.status === "completed").length;
  const observations = opts.runs.reduce((sum, r,) => sum + (r.stats.observations ?? 0), 0,);
  const cards = `
    <div class="admin-stat-card"><div class="admin-stat-value">${
    gradingCell(completed,)
  }</div><div class="admin-stat-label">Completed runs</div></div>
    <div class="admin-stat-card"><div class="admin-stat-value">${
    gradingCell(opts.runs.length,)
  }</div><div class="admin-stat-label">Runs in window</div></div>
    <div class="admin-stat-card"><div class="admin-stat-value">${
    gradingCell(observations,)
  }</div><div class="admin-stat-label">Observations</div></div>`;

  const table = opts.runs.length === 0
    ? '<div class="empty-state">No shadow grading runs recorded</div>'
    : `<table class="admin-table" data-testid="harness-grading-runs">
        <thead><tr><th>Started</th><th>Kind</th><th>Status</th><th>Rubric</th><th>Window</th><th>Characteristics</th></tr></thead>
        <tbody>${
      opts.runs.slice(0, 20,).map((r,) =>
        `<tr><td>${gradingCell(r.startedAt,)}</td><td>${gradingCell(r.kind,)}</td>` +
        `<td>${gradingCell(r.status,)}</td><td>${gradingCell(r.rubricVersion,)}</td>` +
        `<td>${gradingCell(r.windowStart,)} – ${gradingCell(r.windowEnd,)}</td>` +
        `<td>${gradingCell(r.stats.characteristics,)}</td></tr>`
      ).join("",)
    }</tbody></table>`;

  const partial = opts.truncated ? '<p style="font-size: 12px">(partial: scan cap reached)</p>' : "";
  return `<div style="padding: var(--space-6)">
    <h3 style="font-size: 16px; font-weight: 600">Shadow grading runs</h3>
    <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--space-4); margin-bottom: var(--space-4)">${cards}</div>
    ${partial}${table}
  </div>`;
}

export const adminHarness = {
  harnessRunRows: [] as HarnessRunRow[],
  harnessStatCards: [] as HarnessStatCard[],
  harnessModelRows: [] as HarnessModelRow[],
  harnessGapRows: [] as HarnessGapRow[],
  harnessDetail: null as HarnessDetailView | null,
  harnessRunId: "",
  harnessTaskType: "",
  harnessResult: "",
  harnessModelFilter: "",
  harnessProfileFilter: "",
  harnessSearch: "",
  loadingHarness: false,
  loadingHarnessDetail: false,
  harnessError: "",
  harnessFilesOpen: false,
  loadingHarnessFiles: false,
  harnessFilesError: "",
  harnessFilesRoot: "",
  harnessFilesPath: "",
  harnessFileRows: [] as SandboxFileRow[],
  harnessFileViewStatus: "idle" as SandboxFileViewStatus,
  harnessFileViewPath: "",
  harnessFileViewText: "",
  harnessFileViewTruncated: false,
  harnessFileViewError: "",
  harnessGradingRuns: [] as HarnessGradingRunRow[],
  harnessGradingTruncated: false,

  // Pending permission asks (state owned by ./admin-harness-permissions).
  ...harnessPermissions,

  // Pending escalation requests (state owned by ./admin-harness-escalations).
  ...harnessEscalations,

  // Discovered models slice (state owned by ./admin-harness-models).
  ...harnessModels,

  // Usage ledger + breaker slice (state owned by ./admin-harness-usage).
  ...harnessUsage,

  // Tooling failure reports slice (state owned by ./admin-harness-reports).
  ...harnessReports,

  // Scoped projects slice (state owned by ./admin-harness-projects).
  ...harnessProjects,

  // Settings/profiles slice (state owned by ./admin-harness-settings).
  ...repoAccessAdminSlice,
  harnessSettingsEnabled: false,
  harnessRepoAccessEnabled: false,
  harnessProfileRows: [] as HarnessProfileRow[],
  loadingHarnessSettings: false,
  harnessSettingsError: "",
  harnessToggleIntent: false,
  harnessAckModalOpen: false,
  harnessNonprogrammingAckIntent: false,
  savingHarnessSettings: false,
  // Profile CRUD form state (owned by ./admin-harness-settings).
  harnessProfileFormOpen: false,
  harnessProfileEditingName: "",
  harnessProfileFormName: "",
  harnessProfileFormFlavor: "omp",
  harnessProfileFormAuthMode: "",
  harnessProfileFormModel: "",
  harnessProfileFormError: "",
  harnessProfileDeleteName: "",
  harnessProfileCrudBusy: false,

  /** Enable/disable intent; opens the ToS modal for subscription-backed setups. */
  async toggleHarness(): Promise<void> {
    await onHarnessToggle(this,);
  },

  /** Modal confirm — deliberate acknowledgement + enable. */
  async confirmHarnessAck(): Promise<void> {
    await confirmHarnessAck(this,);
  },

  /** Toggle one use-class acknowledgement (unknown uses only). */
  async toggleHarnessUse(useRow: HarnessUseRow,): Promise<void> {
    await toggleHarnessUse(this, useRow,);
  },

  /** Modal decline — nothing is sent; flag stays unset, toggle stays off. */
  declineHarnessAck(): void {
    declineHarnessAck(this,);
  },

  /** Open the redacted add form. */
  openHarnessProfileAdd(): void {
    openHarnessProfileAdd(this,);
  },

  /** Open the redacted edit form for one row. */
  openHarnessProfileEdit(name: string,): void {
    openHarnessProfileEdit(this, name,);
  },

  /** Close the add/edit form without sending anything. */
  closeHarnessProfileForm(): void {
    closeHarnessProfileForm(this,);
  },

  /** Save the current add/edit form. */
  async saveHarnessProfileForm(): Promise<void> {
    await saveHarnessProfileForm(this,);
  },

  /** Ask for explicit confirmation before deleting one profile. */
  requestHarnessProfileDelete(name: string,): void {
    requestHarnessProfileDelete(this, name,);
  },

  /** Dismiss the delete confirmation. */
  cancelHarnessProfileDelete(): void {
    cancelHarnessProfileDelete(this,);
  },

  /** Delete the confirmed profile. */
  async confirmHarnessProfileDelete(): Promise<void> {
    await confirmHarnessProfileDelete(this,);
  },

  /** Escape hatch for tests/direct patches. */
  async applyHarnessSettings(patch: { enabled?: boolean; acknowledgements?: Record<string, boolean> },): Promise<void> {
    await applyHarnessSettings(this, patch,);
  },

  /**
   * Load the runs list, the stats rollup and the settings view together.
   * Each response is classified independently, so a 403 on stats does not
   * blank the run table, and a settings failure does not blank telemetry.
   * @returns {Promise<void>}
   */
  async loadHarness() {
    this.loadingHarness = true;
    this.harnessError = "";
    try {
      const query = buildRunsQuery(this.harnessTaskType, this.harnessResult, RUNS_LIMIT, {
        model: this.harnessModelFilter,
        profile: this.harnessProfileFilter,
      },);

      const [runsRes, statsRes, modelsRes,] = await Promise.allSettled([
        apiFetch(`${RUNS_URL}${query}`, JSON_HEADERS,),
        apiFetch(STATS_URL, JSON_HEADERS,),
        apiFetch(MODELS_URL, JSON_HEADERS,),
        loadHarnessSettings(this,),
        this.loadHarnessReports(),
        this.loadHarnessProjects(),
        this.refreshHarnessPermissions(),
        this.refreshHarnessEscalations(),
      ],);

      if (runsRes.status === "fulfilled") { await this.applyRuns(runsRes.value,); }
      if (statsRes.status === "fulfilled") { await this.applyStats(statsRes.value,); }
      if (modelsRes.status === "fulfilled") { await this.loadHarnessModels(modelsRes.value,); }

      const { tab, models, } = harnessTabLoadError(runsRes, statsRes, modelsRes,);
      if (tab !== null) {
        log.warn("Harness request failed",);
        this.harnessError = tab;
      }

      if (models !== null) { this.harnessModelsError = models; }

      await this.loadHarnessUsage();
      await this.loadHarnessGrading();
    } finally {
      this.loadingHarness = false;
    }
  },

  /**
   * Decode the runs envelope into the table model.
   * @param res - Response from `/api/v1/harness/runs`
   * @returns {Promise<void>}
   */
  /**
   * Load grading-run aggregates for the Harness tab. Optional cut: a failure
   * leaves the panel empty without blanking the rest of the tab.
   * @returns {Promise<void>}
   */
  async loadHarnessGrading() {
    this.harnessGradingRuns = [];
    this.harnessGradingTruncated = false;
    try {
      const res = await apiFetch("/api/v1/admin/grading/runs?limit=50", JSON_HEADERS,);
      if (res.ok) {
        const body = await res.json() as {
          rows?: HarnessGradingRunRow[];
          truncated?: boolean;
        };

        this.harnessGradingRuns = Array.isArray(body?.rows,) ? body.rows : [];
        this.harnessGradingTruncated = body?.truncated === true;
      }
    } catch {
      // Malformed body or offline — leave the optional panel empty.
    }
  },

  /** @returns {string} escaped markup for the Harness grading panel */
  harnessGradingMarkup(): string {
    return renderHarnessGradingPanel({
      runs: this.harnessGradingRuns,
      truncated: this.harnessGradingTruncated,
    },);
  },

  async applyRuns(res: Response,) {
    const failure = await harnessFailure(res, "harness.errorLoadRuns",);
    if (failure !== null) {
      this.harnessRunRows = [];
      this.harnessError = failure;
      return;
    }

    const data = parseOr(
      HarnessRunsResponse,
      await safeResponseJson(res,),
      { items: [] as HarnessRunSummary[], },
      () => {
        showToast("error", t("harness.errorShape",),);
      },
    );

    this.harnessRunRows = buildRunRows(data.items,);
  },

  /**
   * Decode the stats rollup and rebuild the cards + rollup tables.
   * @param res - Response from `/api/v1/harness/stats`
   * @returns {Promise<void>}
   */
  async applyStats(res: Response,) {
    const failure = await harnessFailure(res, "harness.errorLoadStats",);
    if (failure !== null) {
      this.harnessError = failure;
      return;
    }

    const data = parseOr(HarnessStatsSchema, await safeResponseJson(res,), EMPTY_STATS, () => {
      showToast("error", t("harness.errorShape",),);
    },);

    this.harnessStatCards = buildStatCards(data,);
    this.harnessModelRows = buildModelRows(data.byModel,);
    this.harnessGapRows = buildGapRows(data.toolingGaps,);
  },

  /**
   * Rows after the client-side search. Matches task, type, model, result,
   * branch and sha — the fields an operator would type to find a run.
   *
   * Methods, not getters: `admin.ts` spreads this object into the Alpine
   * page, and spread evaluates a getter once and copies the value, which
   * would freeze the filter result at registration time.
   * @returns {HarnessRunRow[]} the rows the table renders
   */
  filteredHarnessRuns(): HarnessRunRow[] {
    return filterHarnessRuns(this.harnessRunRows, this.harnessSearch,);
  },

  /**
   * Whether the runs table should render its empty state.
   * @returns {boolean} true when loaded, error-free, and no rows match
   */
  harnessRunsEmpty(): boolean {
    return !this.loadingHarness && this.harnessError === "" && this.filteredHarnessRuns().length === 0;
  },

  /**
   * Whether the model rollup should render its empty state.
   * @returns {boolean} true when the rollup has no model rows
   */
  harnessModelsEmpty(): boolean {
    return this.harnessModelRows.length === 0;
  },

  /**
   * Whether the tooling-gap list should render its empty state.
   * @returns {boolean} true when the rollup has no tooling gaps
   */
  harnessGapsEmpty(): boolean {
    return this.harnessGapRows.length === 0;
  },

  /** @returns {void} re-run the list with the current filter values */
  searchHarness() {
    this.loadHarness();
  },

  /** @returns {void} reset every filter and reload */
  clearHarnessFilters() {
    this.harnessSearch = "";
    this.harnessTaskType = "";
    this.harnessResult = "";
    this.harnessModelFilter = "";
    this.harnessProfileFilter = "";
    this.loadHarness();
  },

  /**
   * Fetch one run's full record for the activity/detail view. The fetch and
   * its staleness guard live in `./admin-harness-detail`; this only forwards.
   * @param {string} runId - Run id from the table row
   * @returns {Promise<void>}
   */
  async openHarnessRun(runId: string,) {
    await loadHarnessDetail(this, runId,);
  },

  /**
   * Close the detail view.
   * @returns {void}
   */
  closeHarnessRun() {
    this.harnessRunId = "";
    this.harnessDetail = null;
    this.harnessFilesOpen = false;
    resetHarnessFileView(this,);
  },

  /**
   * Load the sandbox file tree root for the open run (approach C).
   * @returns {Promise<void>}
   */
  async openHarnessFiles() {
    if (this.harnessRunId === "") { return; }
    await loadHarnessFiles(this, this.harnessRunId, "",);
  },

  /**
   * Descend into a listed subdirectory of the sandbox tree.
   * @param {string} relPath - entry path relative to the sandbox root.
   * @returns {Promise<void>}
   */
  async navigateHarnessFiles(relPath: string,) {
    if (this.harnessRunId === "") { return; }
    await loadHarnessFiles(this, this.harnessRunId, relPath,);
  },

  /**
   * Climb to the parent directory of the current listing.
   * @returns {Promise<void>}
   */
  async upHarnessFiles() {
    const cut = this.harnessFilesPath.lastIndexOf("/",);
    await this.navigateHarnessFiles(cut === -1 ? "" : this.harnessFilesPath.slice(0, cut,),);
  },

  /**
   * Open-in-editor URI for one tree entry; `""` hides the link when the
   * server did not seed `__EDITOR_FILE_ROOT__` (approach-A gate).
   * @param {string} relPath - entry path relative to the sandbox root.
   * @returns {string} the editor URI, or `""` when unavailable.
   */
  harnessFileHref(relPath: string,): string {
    return sandboxEditorHref(editorFileRoot(), this.harnessFilesRoot, relPath,);
  },

  /**
   * Read one sandbox file into the in-browser viewer (text only, via x-text).
   * @param {string} relPath - entry path relative to the sandbox root.
   * @returns {Promise<void>}
   */
  async openHarnessFile(relPath: string,) {
    if (this.harnessRunId === "") { return; }
    await loadHarnessFile(this, this.harnessRunId, relPath,);
  },

  /** Close the in-browser file viewer. @returns {void} */
  closeHarnessFileView() {
    resetHarnessFileView(this,);
  },
};
