// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * project-service.ts — scoped project summary (P1, A§1.2/§1.5 read side).
 *
 * Facade over the split modules: the public surface (types, consts, class,
 * functions) is frozen here under its original names, so importers need no
 * changes. Implementation lives in project-git-facts (bounded git probes +
 * summary types), project-identity (stable project id resolution),
 * project-probe (live probe + registry upsert + in-memory cache),
 * project-sync (sync/cache tiers, scoping, ledger lanes), instance-rows
 * (shared row mapping), instance-enrol (enrolment lifecycle) and
 * instance-gossip (gossip transport).
 */
export type { InstanceProjectCaller, InstanceProjectListEntry, } from "./instance-enrol";
export type { GossipInstanceProjectIngestSummary, } from "./instance-gossip";
export type { InstanceProject, } from "./instance-rows";
export type {
  ProjectCommitFact,
  ProjectFreshness,
  ProjectRemoteFact,
  ProjectSummary,
  ProjectWorktreeSummary,
} from "./project-git-facts";
export type { ProjectScope, SyncProjectOptions, } from "./project-sync";

export {
  enrolInstanceProject,
  INSTANCE_PROJECT_PRUNE_AFTER_MS,
  INSTANCE_PROJECT_STALE_MS,
  InstanceProjectCredentialConflictError,
  listInstanceProjects,
  pruneStaleInstanceProjects,
  revokeInstanceProject,
  touchInstanceProjectHeartbeat,
} from "./instance-enrol";
export {
  countOwnInstanceProjectsForGossip,
  GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,
  ingestGossipInstanceProjects,
  listOwnInstanceProjectsForGossip,
} from "./instance-gossip";
export {
  INSTANCE_CAPS_MAX_COUNT,
  INSTANCE_CAPS_MAX_LEN,
  INSTANCE_ID_MAX_LEN,
  instanceCapsError,
  instanceIdError,
} from "./instance-rows";
export { PROJECT_ID_FILE, } from "./project-identity";
export { clearProjectProbeCache, probeProject, } from "./project-probe";
export {
  filterSummaryToScope,
  ledgerOwnerLaneFor,
  listCachedProjects,
  projectInScope,
  syncProject,
  syncProjectById,
} from "./project-sync";
