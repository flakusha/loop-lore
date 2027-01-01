// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness TUI HTTP boundary (barrel).
 *
 * The injectable seam lives in ./api-fetch, the wire types in ./api-types
 * and the route functions in ./api-endpoints; this module only re-exports
 * the public surface so existing `./api` importers keep working.
 */
export { API_BASE, } from "../chat";
export {
  cancelQueueTurn,
  decideEscalation,
  decidePermission,
  deleteSettingsProfile,
  editSettingsProfile,
  enqueueQueueTurn,
  enqueueTurns,
  interruptQueueTurn,
  saveSettings,
  setQueueTurnPriority,
} from "./api-actions";
export type { HarnessProfileChanges, } from "./api-actions";
export {
  loadEscalations,
  loadGradingRuns,
  loadLedger,
  loadMetricsText,
  loadModels,
  loadPendingPermissions,
  loadProjectInstances,
  loadProjects,
  loadQueue,
  loadReports,
  loadRunDetail,
  loadRunFiles,
  loadRuns,
  loadSandboxFileContent,
  loadSandboxFiles,
  loadSettings,
  loadStats,
  loadUsage,
  revokeProjectInstance,
} from "./api-endpoints";
export type { HarnessQueueFilters, HarnessReportFilters, HarnessRunFilters, } from "./api-endpoints";
export { buildResult, doFetch, doFetchText, postAction, setFetch, } from "./api-fetch";
export type { HarnessFetchResult, } from "./api-fetch";
export type {
  DiscoveredModel,
  Escalation,
  EscalationDecisionResponse,
  EscalationsResponse,
  EscalationsView,
  GradingRunRow,
  GradingRunStats,
  GradingRunsView,
  HarnessSettingsPatch,
  InstanceProjectListEntry,
  LedgerRow,
  LedgerView,
  ModelsView,
  PendingEscalation,
  PendingPermission,
  PendingPermissionsResponse,
  PermissionDecision,
  PermissionDecisionResponse,
  ProjectInstanceRevokeView,
  ProjectInstancesView,
  ProjectSummary,
  ProjectsView,
  QueueCancelResponse,
  QueuedTurn,
  QueueEnqueuePayload,
  QueueEnqueueResponse,
  QueueTurnInput,
  QueueView,
  ReportRow,
  ReportsView,
  SandboxEntry,
  SandboxFileReadView,
  SandboxFiles,
  SandboxFilesView,
  SettingsProfile,
  SettingsView,
} from "./api-types";
