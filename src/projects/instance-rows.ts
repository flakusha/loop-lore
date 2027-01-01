// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared instance_projects row mapping (moved from project-service.ts):
 * the wire shape plus caps JSON decoding used by enrol and gossip paths.
 */
import { jsonParseOr, } from "../utils";

/** One instance enrolment row (D-5), caps decoded from stored JSON. */
export interface InstanceProject {
  instanceId: string;
  projectId: string;
  caps: string[];
  lastHeartbeatAt: string;
}

export const INSTANCE_ID_MAX_LEN = 256;
export const INSTANCE_CAPS_MAX_COUNT = 32;
export const INSTANCE_CAPS_MAX_LEN = 128;

/** Validation message for an instance id value, or null when valid. */
export function instanceIdError(value: unknown,): string | null {
  if (typeof value !== "string" || value.trim() === "") { return "instanceId must be a non-empty string"; }
  if (value.length > INSTANCE_ID_MAX_LEN) { return `instanceId exceeds ${INSTANCE_ID_MAX_LEN} characters`; }
  if (/[\u0000-\u001f\u007f]/.test(value,)) { return "instanceId must not contain control characters"; }
  return null;
}

/** Validation message for a caps value (undefined = none), or null when valid. */
export function instanceCapsError(value: unknown,): string | null {
  if (value === undefined) { return null; }
  if (!Array.isArray(value,)) { return "caps must be an array of strings"; }
  if (value.length > INSTANCE_CAPS_MAX_COUNT) { return `caps exceeds ${INSTANCE_CAPS_MAX_COUNT} entries`; }
  for (const cap of value) {
    if (typeof cap !== "string" || cap.trim() === "") { return "caps entries must be non-empty strings"; }
    if (cap.length > INSTANCE_CAPS_MAX_LEN) { return `caps entries exceed ${INSTANCE_CAPS_MAX_LEN} characters`; }
  }

  return null;
}

/** Decode stored caps JSON; only enrol writes rows, so garbage reads as []. */
export function parseCaps(text: string,): string[] {
  const parsed: unknown = jsonParseOr(text, [],);
  return Array.isArray(parsed,) ? parsed.filter((c,): c is string => typeof c === "string") : [];
}

/** Map one registry row to the wire shape. */
export function toInstanceProject(
  row: { instance_id: string; project_id: string; caps: string; last_heartbeat_at: string },
): InstanceProject {
  return {
    instanceId: row.instance_id,
    projectId: row.project_id,
    caps: parseCaps(row.caps,),
    lastHeartbeatAt: row.last_heartbeat_at,
  };
}
