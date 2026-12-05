// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/bootstrap-peers.ts — turn operator-configured federation
// peers into registry rows once, at boot. `federation.peers` is trust config,
// not a discovery hint: an origin listed here becomes `mesh_peers.state='trusted'`.
//
// Config peers carry only an origin and optional TLS trust overrides. No
// token is stored here, so `byoKey.encryptionKey` is not needed for this
// path; a token-bearing workload peer must go through `savePeerWorkload`,
// which encrypts with that key. No peer material is ever logged.

import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { getChildLogger, } from "../logger";
import { upsertPeer, } from "./coordinator";
import { canonicalOrigin, } from "./peer-fetch";

/**
 * Bootstrap trusted peer rows from `config.federation.peers`.
 *
 * Merge rule: an existing `trusted` row is left untouched (never downgraded,
 * and its operator-set capabilities are preserved); an absent or non-trusted
 * row is upgraded to `trusted`. Repeating a boot is idempotent. Config
 * entries whose origin cannot be canonicalized are skipped with a warning.
 * @param database Per-instance database
 * @param config Loaded server config
 * @returns Canonical origins written or upgraded in this pass
 */
export async function bootstrapPeersFromConfig({
  database,
  config,
}: {
  database: Db;
  config: Config;
},): Promise<string[]> {
  if (config.federation?.enabled !== true) { return []; }

  const federation: FederationConfig = config.federation;
  const written: string[] = [];
  for (const [index, peer,] of federation.peers.entries()) {
    const origin = canonicalOrigin(peer.origin,);
    if (origin === null) {
      getChildLogger("federation/bootstrap-peers",)?.warn(
        "configured peer origin is not an http(s) URL — skipped",
        { index, },
      );

      continue;
    }

    const existing = await database
      .selectFrom("mesh_peers",)
      .select("state",)
      .where("origin", "=", origin,)
      .executeTakeFirst();

    if (existing?.state === "trusted") { continue; }

    await upsertPeer(database, { origin, state: "trusted", },);
    written.push(origin,);
  }

  return written;
}
