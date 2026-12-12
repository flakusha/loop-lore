// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/bootstrap-peers.ts — turn operator-configured federation
// peers into registry rows once, at boot. `federation.peers` is trust config,
// not a discovery hint: an origin listed here becomes `mesh_peers.state='trusted'`.
//
// Config peers carry an origin and optional TLS trust overrides. A peer may
// also name `sharedTokenEnv`: that env var's value is encrypted at boot
// under `byoKey.encryptionKey` and stored as the peer's workload token, so
// a loopback pair can be provisioned with zero admin steps. Workload trust
// and allowed classes stay explicit admin decisions (`savePeerWorkload` /
// the workload-trust toggle) — bootstrap never grants them. No peer
// material is ever logged.

import type { Config, FederationConfig, FederationPeerConfig, } from "../config/schema";
import { encryptValue, } from "../crypto/byok";
import type { Db, } from "../db";
import type { PeerAuthMode, } from "../db/enums";
import { getChildLogger, } from "../logger";
import { upsertPeer, } from "./coordinator";
import { publicOriginOf, } from "./gossip";
import { canonicalOrigin, } from "./peer-fetch";
import { PeerWorkloadValidationError, selfOriginAliases, validatePeerWorkloadSave, } from "./peer-registry-validation";

/** Encrypted bootstrap token plus its derived auth mode. */
interface BootstrapToken {
  tokenEnc: string;
  authMode: PeerAuthMode;
}

/**
 * Resolve and encrypt the bootstrap workload token for one configured peer.
 *
 * Returns null — the caller then bootstraps a tokenless mesh-trust row —
 * when the peer names no `sharedTokenEnv`, when that variable is unset or
 * empty, when no `byoKey.encryptionKey` is configured, or when the token
 * fails save validation. Every degradation warns once per boot with the
 * origin and env-var NAME (never the value) and never fails boot.
 * @param config Loaded server config
 * @param peer Configured peer entry
 * @param origin Canonical peer origin
 * @returns Encrypted token + auth mode, or null
 */
async function resolveBootstrapToken(
  config: Config,
  peer: FederationPeerConfig,
  origin: string,
): Promise<BootstrapToken | null> {
  const envName = peer.sharedTokenEnv?.trim() ?? "";
  if (envName === "") { return null; }

  const logger = getChildLogger("federation/bootstrap-peers",);
  const token = process.env[envName]?.trim() ?? "";
  if (token === "") {
    logger?.warn("sharedTokenEnv names an unset or empty env var — bootstrapping peer without a workload token", {
      origin,
      env: envName,
    },);

    return null;
  }

  const encryptionKey = config.byoKey?.encryptionKey ?? "";
  if (encryptionKey === "") {
    logger?.warn(
      "byoKey.encryptionKey is not configured — cannot encrypt bootstrap peer token, bootstrapping without one",
      { origin, },
    );

    return null;
  }

  try {
    const validated = validatePeerWorkloadSave({ origin, sharedToken: token, },);
    return { tokenEnc: await encryptValue(token, encryptionKey,), authMode: validated.authMode, };
  } catch (error: unknown) {
    logger?.warn("bootstrap peer token rejected — bootstrapping without one", {
      origin,
      reason: error instanceof PeerWorkloadValidationError ? error.reason : "unknown",
    },);

    return null;
  }
}

/**
 * Bootstrap trusted peer rows from `config.federation.peers`.
 *
 * Merge rule: an existing `trusted` row is left untouched (never downgraded,
 * and its operator-set capabilities are preserved); an absent or non-trusted
 * row is upgraded to `trusted`. A `sharedTokenEnv` token is encrypted and
 * stored only onto a row that has none yet — repeating a boot never
 * overwrites a stored token. Config entries whose origin cannot be
 * canonicalized are skipped with a warning.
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

  const selfOrigins = new Set<string>(
    config.server === undefined ? [] : selfOriginAliases(publicOriginOf(config.server,),),
  );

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

    if (selfOrigins.has(origin,)) {
      getChildLogger("federation/bootstrap-peers",)?.warn(
        "configured peer origin is this instance itself — skipped",
        { origin, },
      );

      continue;
    }

    const existing = await database
      .selectFrom("mesh_peers",)
      .select(["state", "shared_token_enc",],)
      .where("origin", "=", origin,)
      .executeTakeFirst();

    // An already-stored token is never overwritten at boot: an admin save
    // (or an earlier bootstrap) wins over whatever the env now holds.
    if (existing?.state === "trusted" && existing.shared_token_enc !== null) { continue; }

    const provision = existing?.shared_token_enc == null
      ? await resolveBootstrapToken(config, peer, origin,)
      : null;

    let upgraded = false;
    if (existing?.state !== "trusted") {
      await upsertPeer(database, { origin, state: "trusted", },);
      upgraded = true;
    }

    if (provision !== null) {
      await database
        .updateTable("mesh_peers",)
        .set({ shared_token_enc: provision.tokenEnc, auth_mode: provision.authMode, },)
        .where("origin", "=", origin,)
        .execute();

      upgraded = true;
    }

    if (upgraded) { written.push(origin,); }
  }

  return written;
}
