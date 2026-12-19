// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * repo-access — the RSI repo-root access tier (epic-harness-rsi-repo-access).
 *
 * SECURITY BOUNDARY: this tier lets the server-resolved `internal-service`
 * principal execute repo commands and touch repo-root paths. It is disabled
 * by default (settings.ts), gated fail-closed at every decision point
 * (gate.ts), scoped by principal kind (principal-scope.ts), and audited per
 * decision into `tool_call_audit` (migration 092). Only the operator may
 * enable it — file config `harness.repoAccess.enabled` or the admin
 * harness-settings override; nothing in the codebase auto-enables it.
 */
export {
  HARNESS_REPO_CAPABILITIES,
  type RepoCapability,
  toRepoCapability,
} from "./capabilities";
export {
  type EscalationRateLimiter,
  type RepoRootChangeInput,
  type RepoRootChangeOutcome,
  requestRepoRootChange,
} from "./escalation";
export {
  type EscalationDecision,
  type EscalationResolution,
  listPendingEscalations,
  type PendingEscalation,
  type PendingEscalationList,
  resolveEscalation,
} from "./escalation-queue";
export { REPO_ACCESS_ESCALATION_TOOL, } from "./escalation-rows";
export {
  assertRepoAccessExecution,
  REPO_ACCESS_AUDIT_TOOL,
  type RepoAccessGateInput,
  type RepoAccessVerdict,
} from "./gate";
export {
  type ChatBranchGrantsInput,
  DEFAULT_KIND_GRANTS,
  holdsCapability,
  loadChatBranchGrants,
  resolveChatBranchGrants,
  type ResolveChatBranchGrantsInput,
  resolveRepoGrants,
  type ResolveRepoGrantsInput,
  saveChatBranchGrants,
  type SaveChatBranchGrantsInput,
} from "./grants";
export {
  assertParamsWithinPrincipalScope,
  type PrincipalScopeInput,
} from "./principal-guard";
export {
  type RepoAccessPrincipal,
  type RepoScopeResolution,
  resolveScopeRoot,
  setRepoScopeRootDetectorForTests,
} from "./principal-scope";
export {
  applyStoredRepoAccessSettings,
  getRepoAccessSettings,
  initRepoAccessSettings,
  REPO_ACCESS_SETTINGS_ENABLED_KEY,
  repoAccessSettings,
  type RepoAccessSettingsView,
  resetRepoAccessSettings,
  saveRepoAccessSettings,
} from "./settings";
