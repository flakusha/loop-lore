// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Trust modifier for memory prompt provisioning. */
import type { Kysely, } from "kysely";
import { RelationshipsService, } from "../../../characters/services/relationships-service";
import type { DB, } from "../../../db/schema";

/**
 * Compute the trust modifier for a viewer based on average trust
 * across all chat participants.
 * @param db
 * @param viewerId
 * @param participantIds
 * @param worldId
 * @returns average trust in [-1, 1], or 0 when no relationships exist
 */
export async function computeTrustModifier(
  db: Kysely<DB>,
  viewerId: string,
  participantIds: string[],
  worldId: string | null,
): Promise<number> {
  if (participantIds.length === 0) { return 0; }

  const relationshipsService = RelationshipsService(db,);
  let totalTrust = 0;
  let count = 0;

  for (const participantId of participantIds) {
    if (participantId === viewerId) { continue; }
    const rel = await relationshipsService.getRelationship(
      viewerId,
      participantId,
      worldId ?? undefined,
    );

    if (rel) {
      totalTrust += rel.trust;
      count++;
    }
  }

  if (count === 0) { return 0; }
  return Math.max(-1, Math.min(1, (totalTrust / count) / 100,),);
}
