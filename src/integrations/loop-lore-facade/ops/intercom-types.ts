// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/intercom-types.ts — the contract both
// halves of TASK-harness-inter-agent-messaging-lanes share. Owned by the
// lane-ops worker; the messaging worker imports it read-only.

/** Facade op names claimed by the intercom lanes. */
export const INTERCOM_OPS = {
  claimLane: "intercom.claim_lane",
  releaseLane: "intercom.release_lane",
  researchDiscover: "intercom.research_discover",
  send: "intercom.send",
  cancel: "intercom.cancel",
} as const;

/** Marker filename prefix under `.tmp/intercom/`. */
export const INTERCOM_LANE_FILE_PREFIX = "LANE-";

/** Fail-closed lane-name grammar: no paths, no separators, 1-64 chars. */
export const INTERCOM_SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Who originated an intercom message. */
export type IntercomSendKind =
  | "main_to_subagent"
  | "subagent_to_main"
  | "subagent_to_subagent"
  | "main_to_main";

/** Result of claiming a lane. Owner is server-derived, never body-supplied. */
export interface IntercomLaneClaimPayload {
  op: typeof INTERCOM_OPS.claimLane;
  lane: string;
  owner: string;
  claimedAt: string;
}

/** Result of releasing a lane (markerDeleted is false when none existed). */
export interface IntercomLaneReleasePayload {
  op: typeof INTERCOM_OPS.releaseLane;
  lane: string;
  released: boolean;
  markerDeleted: boolean;
}

/** One read-only research discovery hit; path is relative to the scan root. */
export interface IntercomResearchMatch {
  path: string;
  line: number;
}

/** Result of a bounded, read-only `.tmp/research` + `.plan` scan. */
export interface IntercomResearchDiscoverPayload {
  op: typeof INTERCOM_OPS.researchDiscover;
  query: string;
  limit: number;
  matches: IntercomResearchMatch[];
}

/** Envelope accepted by the messaging half. */
export interface IntercomSendPayload {
  op: typeof INTERCOM_OPS.send;
  correlationId: string;
  kind: IntercomSendKind;
  from: string;
  to: string;
  accepted: boolean;
}

/** Cancellation result for one correlation id. */
export interface IntercomCancelPayload {
  op: typeof INTERCOM_OPS.cancel;
  correlationId: string;
  cancelled: boolean;
}
