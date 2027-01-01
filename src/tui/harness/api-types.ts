// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness TUI wire types: server-schema derivations shared by the fetch
 * seam (./api-fetch) and the route functions (./api-endpoints).
 */
import type { Static, } from "@sinclair/typebox";
import type {
  HarnessDiscoveredModelSchema,
  HarnessEscalationDecisionResponse,
  HarnessEscalationsResponse,
  HarnessLedgerResponse,
  HarnessLedgerRowSchema,
  HarnessModelsResponse,
  HarnessPendingEscalationSchema,
  HarnessPendingPermission,
  HarnessPermissionDecisionResponse,
  HarnessPermissionsView,
  HarnessQueueCancelResponse,
  HarnessQueuedTurnSchema,
  HarnessQueueEnqueueRequest,
  HarnessQueueEnqueueResponse,
  HarnessQueueResponse,
  HarnessReportRowSchema,
  HarnessReportsResponse,
  HarnessSandboxFileReadSchema,
  HarnessSandboxFilesSchema,
  HarnessSettingsResponse,
} from "../../frontend/alpine/admin-harness-schema";
import type { InstanceProjectListEntry, ProjectSummary, } from "../../projects/project-service";

/**
 * The permission wire shapes are derived from the server's schemas (the same
 * module the routes and the web surface use), so the TUI cannot drift from
 * the API: no field name is restated here.
 */
export type PendingPermission = HarnessPendingPermission;
export type PendingPermissionsResponse = HarnessPermissionsView;
export type PermissionDecisionResponse = Static<typeof HarnessPermissionDecisionResponse>;

/** Queue wire shapes, derived from the same canonical schemas the routes use. */
export type QueuedTurn = Static<typeof HarnessQueuedTurnSchema>;
export type QueueView = Static<typeof HarnessQueueResponse>;
export type QueueCancelResponse = Static<typeof HarnessQueueCancelResponse>;
/** Enqueue body + acknowledgement, derived from the admin panel wire types. */
export type QueueEnqueuePayload = Static<typeof HarnessQueueEnqueueRequest>;
export type QueueEnqueueResponse = Static<typeof HarnessQueueEnqueueResponse>;

/** One enqueue input; the route validates the model, principal and worktree. */
export interface QueueTurnInput {
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  turnKey?: string;
  model?: string;
  priority?: number;
  deadline?: string;
  worktreeRef?: string;
}

/** Settings patch; omitted fields are left untouched by the server. */
export interface HarnessSettingsPatch {
  enabled?: boolean;
  acknowledgements?: Record<string, boolean>;
  nonprogrammingAcknowledgements?: Record<string, boolean>;
  repoAccessEnabled?: boolean;
}

/** Escalation wire shapes, derived from the same canonical admin schema. */
export type PendingEscalation = Static<typeof HarnessPendingEscalationSchema>;
export type EscalationsView = Static<typeof HarnessEscalationsResponse>;
export type EscalationDecisionResponse = Static<typeof HarnessEscalationDecisionResponse>;

/** Model discovery wire shapes, derived from the canonical admin schema. */
export type DiscoveredModel = Static<typeof HarnessDiscoveredModelSchema>;
export type ModelsView = Static<typeof HarnessModelsResponse>;

/** Settings view wire shapes, derived from the canonical admin schema. */
export type SettingsView = Static<typeof HarnessSettingsResponse>;
export type SettingsProfile = SettingsView["profiles"][number];

/** Ledger wire shapes, derived from the canonical admin schema. */
export type LedgerRow = Static<typeof HarnessLedgerRowSchema>;
export type LedgerView = Static<typeof HarnessLedgerResponse>;

/** Scoped project wire shapes, derived from the canonical service types. */
export type { ProjectSummary, };
export interface ProjectsView {
  projects: ProjectSummary[];
}

/** Enrolled-instance wire shapes, derived from the canonical service type. */
export type { InstanceProjectListEntry, };
export interface ProjectInstancesView {
  instances: InstanceProjectListEntry[];
}

/** Revoke acknowledgement from `DELETE /api/v1/projects/:id/enrol` (routes/harness/projects.ts). */
export interface ProjectInstanceRevokeView {
  instanceId: string;
  projectId: string;
  revoked: boolean;
}

/** Tooling report wire shapes, derived from the canonical admin schema. */
export type ReportRow = Static<typeof HarnessReportRowSchema>;
export type ReportsView = Static<typeof HarnessReportsResponse>;

/** Shadow-grading run wire shapes (routes/admin/grading.ts). */
export interface GradingRunStats {
  observations: number | null;
  skipped: number | null;
  groups: number | null;
  characteristics: number | null;
}
export interface GradingRunRow {
  kind: string;
  status: string;
  rubricVersion: string;
  windowStart: string;
  windowEnd: string;
  startedAt: string | null;
  finishedAt: string;
  stats: GradingRunStats;
}
export interface GradingRunsView {
  rows: GradingRunRow[];
  totalRows: number;
  truncated: boolean;
  sinceIso: string;
  untilIso: string;
}

/** Sandbox file wire shapes, derived from the canonical admin schema. */
export type SandboxFilesView = Static<typeof HarnessSandboxFilesSchema>;
export type SandboxEntry = SandboxFilesView["entries"][number];
/** One sandbox file's capped content, derived from the canonical admin schema. */
export type SandboxFileReadView = Static<typeof HarnessSandboxFileReadSchema>;

/** Dev-compatible aliases (pre-split module names). */
export type EscalationsResponse = Static<typeof HarnessEscalationsResponse>;
export type Escalation = EscalationsResponse["items"][number];
export type SandboxFiles = Static<typeof HarnessSandboxFilesSchema>;

/** The two decisions the queue accepts (one-shot allow / one-shot reject). */
export type PermissionDecision = "approve" | "deny";
