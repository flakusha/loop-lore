// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/federation-mesh-auth.ts — mesh route options and the shared
// inbound peer trust guard. Split out of `federation-mesh.ts` (size budget);
// re-exported from there for existing callers.
import type { Config, } from "../config/schema";
import type { Db, } from "../db";
import { canonicalOrigin, } from "../federation/peer-fetch";
import { assertTrustedPeer, } from "../federation/sharing";
import { ErrorCode, HttpStatus, jsonError, } from "./http-utils";

export interface MeshRouteOpts {
  config: Config;
  database: Db;
}

/**
 * Inbound peer trust guard shared by every mesh receiver route: canonicalize
 * the claimed origin (400 when unusable), then require a trusted peer (403).
 * Returns the canonical origin to operate on, or the error response to send.
 * @param database
 * @param rawOrigin
 * @returns {Promise} canonical origin, or a 400/403 response.
 */
export async function authorizeMeshPeer(
  database: Db,
  rawOrigin: string,
): Promise<{ origin: string } | Response> {
  const origin = canonicalOrigin(rawOrigin,);
  if (origin === null) {
    return jsonError({
      message: "invalid envelope origin",
      status: HttpStatus.BadRequest,
      code: ErrorCode.BadRequest,
    },);
  }

  const trusted = await assertTrustedPeer(database, origin,);
  if (!trusted) {
    return jsonError({
      message: "untrusted peer",
      status: HttpStatus.Forbidden,
      code: ErrorCode.Forbidden,
    },);
  }

  return { origin, };
}
