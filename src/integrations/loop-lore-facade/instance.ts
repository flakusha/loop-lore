// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/instance.ts — process-wide facade op
// registry singleton, mirroring the governanceRateLimiter singleton style
// (src/api-governance/rate-limiting/instance.ts): built lazily by the first
// HTTP surface that needs it, resettable so tests can rebuild against their
// own :memory: database.

import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { registerAssetsOps, } from "./ops/assets";
import { registerCharactersOps, } from "./ops/characters";
import { registerChatOps, } from "./ops/chat";
import { registerDelegateTaskOps, } from "./ops/delegation";
import { registerExternalToolOps, } from "./ops/external-tools";
import { registerGenerationOps, } from "./ops/generation";
import { registerIntercomLanesOps, } from "./ops/intercom-lanes";
import { registerIntercomMessagingOps, } from "./ops/intercom-messaging";
import { registerMemoryOps, } from "./ops/memory";
import { registerRepoAccessOps, } from "./ops/repo-access";
import { registerRpgOps, } from "./ops/rpg";
import { createFacadeRegistry, type FacadeRegistry, } from "./registry";

/** Deps the singleton ops close over — the app's handles, bound once. */
export interface FacadeRegistryDeps {
  database: Kysely<DB>;
  config: Config;
}

let singleton: FacadeRegistry | null = null;

/**
 * Process-wide facade registry (one per server process). Built ONCE with the
 * first caller's deps — server boot passes the same database/config to every
 * plugin instance; tests call {@link resetFacadeRegistry} before each build
 * so the ops re-bind to the current test database.
 * @param deps - database/config the chat + generation ops close over
 * @returns the shared registry with every op registered
 */
export function getFacadeRegistry(deps: FacadeRegistryDeps,): FacadeRegistry {
  if (!singleton) {
    const registry = createFacadeRegistry();
    registerChatOps(registry, deps,);
    registerGenerationOps(registry, deps,);
    // RSI repo-access tier (epic-harness-rsi-repo-access): registered with
    // the SAME deps as every other domain. The ops are harmless on a shared
    // registry — the tier stays inert until the operator enables it
    // (repo-access/settings.ts), and every op re-runs the fail-closed gate
    // + audit inside the handler (ops/repo-access.ts).
    registerRepoAccessOps(registry, deps,);
    // External-tool tier (rtk_run/ctx_call): registered on the same registry
    // for MCP discovery, but every op re-checks LOOP_LORE_EXTERNAL_TOOLS
    // inside its handler and facade authz admits only internal-service.
    registerExternalToolOps(registry, deps,);
    // The four data domains (harness parity gap #6): assets, characters,
    // memory and rpg reach the SAME registry, so every MCP/ACP surface that
    // routes through it serves them. Each domain is admitted per principal
    // kind by the facade authz (fail-closed) and scopes every read to the
    // calling actor.
    registerAssetsOps(registry, deps,);
    registerCharactersOps(registry, deps,);
    registerDelegateTaskOps(registry, deps,);
    registerIntercomLanesOps(registry, deps,);
    registerIntercomMessagingOps(registry, deps,);
    registerMemoryOps(registry, deps,);
    registerRpgOps(registry, deps,);
    singleton = registry;
  }

  return singleton;
}

/** Drop the singleton so the next {@link getFacadeRegistry} rebuilds it. */
export function resetFacadeRegistry(): void {
  singleton = null;
}
