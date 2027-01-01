// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 435
// Cohesive boot composition root: splitting the linear startup sequence would obscure ordering.
import { serve, } from "bun";
import { applyStoredAgeGateConfig, initAgeGate, } from "../age-gate/controller";
import { initAssistantQuota, } from "../assistant/quota/engine";
import { checkChatAccess, } from "../chat/service";
import { ensureTlsCerts, } from "../config/cert";
import { applyConfigChange, initConfigHotApply, onConfigChange, } from "../config/hot-apply";
import { applyHotConfig, } from "../config/hot-apply-consumers";
import { acquireInstanceLock, } from "../config/instance-lock";
import { domainConfigsDir, loadConfig, } from "../config/load";
import type { Config, } from "../config/schema";
import {
  resolveDbPath,
  resolveInstanceDir,
  resolveInstanceSlugOrNull,
  setEffectiveServerBind,
} from "../config/state-dir";
import { defaultJobs, runCronCatchUp, startAppScheduler, } from "../cron";
import { initAnonymousMode, initSmk, } from "../crypto";
import { getDatabase, } from "../db/index";
import { runDataMigrations, runMigrations, } from "../db/migrate";
import { seedDefaultActors, } from "../db/seed";
import { createApp, } from "../elysia-app";
import { featuresForOpts, } from "../features/surface";
import { bootstrapPeersFromConfig, } from "../federation/bootstrap-peers";
import { initializeProviders, } from "../generation";
import { isGenerationHeld, } from "../generation/global-hold";
import { initDefaultHooks, } from "../generation/hooks";
import { hydratePendingMessages, } from "../generation/pending-message-store";
import { bindSharedQuotaEngine, } from "../generation/quota-engine";
import { setVideoBackendInstances, } from "../generation/video-backend-instances";
import { setVideoJobPumpHoldCheck, } from "../generation/video-jobs";
import {
  applyStoredHarnessSettings,
  initHarnessAdminSettings,
  initHarnessTranscriptsSettings,
} from "../integrations/harness/admin-settings";
import { applyStoredInboundSettings, initInboundSettings, } from "../integrations/inbound/settings";
import { maybeStartStdioProxyListener, } from "../integrations/inbound/stdio-proxy-listener";
import { runBootIntegrityGate, } from "../integrity/boot";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import { loadCharacteristicsCatalog, setRoutingCatalog, } from "../models/grading-characteristics-catalog";
import { loadRankingOverrides, } from "../models/ranking-overrides";
import { applyStoredNsfwConfig, initNsfwRuntimeConfig, } from "../nsfw/runtime-config";
import { loadAllPlugins, } from "../plugins";
import { loadRemoteMediaConfig, } from "../remote-media/config";
import { createRoomGateway, isRoomIceRequest, isRoomUpgradeRequest, } from "../remote-media/room/signaling";
import { configureDocsNav, } from "../routes/views/layout";
import {
  applyEnvironmentOverrides,
  seedConfiguredContent,
  seedConfiguredUsers,
  seedHarnessModelCapabilities,
} from "../seeding";
import { createJobJournal, setJobJournal, } from "../services/job-journal";
import { ServerExternalManager, } from "../services/server-external-manager";
import { asError, } from "../utils";
import { resolveAssetRoots, } from "./asset-roots";
import { resolveBindHost, } from "./bind-host";
import { seedDynamicContent, } from "./boot-seed";
import { combineWebsocketHandlers, } from "./combined-ws";
import { createRequestHandler, handleApiRequest, } from "./handler";
import { initAssetCompression, } from "./init-asset-compression";
import { initBackgroundServices, } from "./init-background-services";
import { createBootReconcilers, runRestartRecovery, } from "./restart-recovery";
import { registerShutdownHandlers, } from "./shutdown";
import { createNonApiHandler, } from "./static-files";
import { buildStaticRoutes, } from "./static-routes";
import { createTerminalGateway, type TerminalSocketData, } from "./terminal-ws";
import { isTerminalUpgradeRequest, } from "./terminal-ws-protocol";

import { runWatchdogSupervisor, watchdogBootMode, } from "./watchdog/boot";

import {
  applyStoredRepoAccessSettings,
  initRepoAccessSettings,
} from "../integrations/harness/repo-access";

import { instanceIdFor, setAdvertisedBind, } from "../config/advertised-bind";
import { declaredWorkloadClasses, isRelayNode, } from "../federation/peer-capabilities";
import { setLimitHitEventsEnabled, } from "../generation/routing/limit-hit";
import { initHarnessTurnQueue, } from "../integrations/harness/queue";
import { getHarnessRuntime, initHarnessRuntime, refreshHarnessGradingScores, } from "../integrations/harness/runtime";
import { startSelfAnnounce, } from "../projects/self-announce";
import { createResponsePolicy, } from "./response-policy";
import { setStartupReady, } from "./startup-checks";

/** Warn loudly when BYOK is on but no master secret can seal stored keys. */
function warnByokWithoutSecret(config: Config, logger: ReturnType<typeof getLogger>,): void {
  if (config.byoKey?.enabled && !config.byoKey.encryptionKey) {
    logger.warn("BYOK enabled without byoKey.encryptionKey; stored keys cannot be sealed", {
      module: "server",
    },);
  }
}

/**
 * Bootstrap the Loop Lore HTTP/HTTPS server: init subsystems, seed the DB,
 * pre-compress static assets, load plugins, and wire graceful shutdown.
 */
/** Provider instance name for an auto-discovered SD backend by API family. */
function autoProviderName(apiFamily: string,): string {
  if (apiFamily === "comfyui") { return "comfyui-auto"; }
  if (apiFamily === "sdcpp") { return "sdcpp-auto"; }
  return "sd-server-auto";
}

export async function start() {
  // Opt-in process supervision. Supervised children carry LOOP_LORE_WATCHDOG=1
  // and never re-supervise; default startup stays a plain server.
  if (watchdogBootMode(process.env,) === "supervisor") {
    process.exit(await runWatchdogSupervisor(),);
  }

  // Bootstrap logger before config load (template expansion needs it)
  createLogger();
  let config = loadConfig();
  // Resolve the configured bind host now: a DNS name (including the default
  // "localhost") can block for seconds, and the listener only needs the
  // literal after migrations/seeds. Wrap failures so a rejection before the
  // bind point is rethrown there instead of surfacing as unhandled.
  const bindAddressResult = resolveBindHost({ host: config.server.host, },).then(
    (address,) => ({ ok: true as const, address, }),
    (error: unknown,) => ({ ok: false as const, error, }),
  );

  const features = featuresForOpts({ config, },);
  // Pin the effective server bind before any path resolution so the DB and
  // runtime instance dirs derive the same slug (explicit args still win).
  setEffectiveServerBind(config.server,);
  setGlobalLogger(createLogger(config.logging,),);
  initAgeGate(config.ageGate,);
  initNsfwRuntimeConfig(config.nsfw,);
  // `loadConfig` omits the harness section entirely when unconfigured (the
  // schema default does not materialize it) — seed an empty section so the
  // admin settings store still reads as "disabled, no profiles". The ACP
  // runtime is composed after migrations with the boot-time catalog (both
  // take effect on restart).
  const harnessAcp = config.harness?.acp ?? { enabled: false, profiles: [], };
  if (features.harness) {
    initHarnessAdminSettings(harnessAcp,);
    initHarnessTranscriptsSettings(config.harness?.transcripts,);
  }

  // Inbound MCP/ACP studio servers (§3.3): seed the effective-settings store
  // from the file layer. Deny-by-default — an omitted `integrations.inbound`
  // section seeds as "disabled, no principal", so the stdio entrypoints
  // refuse to serve until the operator configures it.
  if (features.harness) {
    initInboundSettings(
      config.integrations?.inbound ?? {
        mcpEnabled: false,
        acpEnabled: false,
        principalUserId: "",
        principalScope: "read",
        // Loopback default mirrors the schema default; remote bind is refused
        // by the proxy listener, not defaulted here.
        proxyBind: "127.0.0.1",
      },
    );
  }

  // RSI repo-access tier: seeded from the file layer only (absent = off);
  // the operator's stored admin override re-applies below, after the DB
  // opens. Disabled by default; never auto-enabled.
  if (features.harness) { initRepoAccessSettings(config.harness?.repoAccess,); }

  if (features.chat || features.business) { initAssistantQuota(config.assistant,); }
  // Seed the hot-apply snapshot and register live consumers so config edits
  // re-apply without a restart (see src/config/hot-apply.ts).
  initConfigHotApply(config,);
  onConfigChange(applyHotConfig,);
  await initSmk(config.encryption,);
  initAnonymousMode(config,);

  // ── Auto-discover SD backends if not configured ──────────
  // Relay nodes route and advertise only: no provider registry to fill.
  const relayNode = isRelayNode(config,);
  if (!relayNode && (!config.generation.providers.sd || config.generation.providers.sd.length === 0)) {
    const { discoverBackends, backendToConfig, } = await import("../services/sd-discovery");
    const discovered = await discoverBackends({ timeoutMs: 2000, },);
    if (discovered.length > 0) {
      config = {
        ...config,
        generation: {
          ...config.generation,
          providers: {
            ...config.generation.providers,
            sd: Array.from(discovered, (b,) => backendToConfig(b, autoProviderName(b.apiFamily,),),),
          },
        },
      };
    }
  }

  if (!relayNode) {
    initializeProviders(config,);
    initDefaultHooks();
  }

  // Fail loud before opening the DB when another live process already owns
  // this instance dir (same derived slug by accident); see instance-lock.ts.
  // An unstable slug (ephemeral port, no pinned instance) has no stable dir
  // to lock — resolveDbPath below rejects it as before.
  const instanceLock = resolveInstanceSlugOrNull(process.env, config.server,) === null
    ? undefined
    : acquireInstanceLock(resolveInstanceDir(process.env, config.server,),);

  const database = getDatabase(resolveDbPath(process.env, config.server,),);
  const logger = getLogger();
  bindSharedQuotaEngine(database,);

  // ── Periodic key rotation + telemetry retention ──────────
  // Owned by the cron scheduler (started after migrations below): jobs
  // `crypto.key-rotation-check` and `telemetry.retention`. No raw timers here.

  const serverManager = new ServerExternalManager(logger,);
  const serverLogger = logger.child({ module: "server", },);

  // ── Non-API request handler (views, docs, static files) ──
  // Same resolved docs config drives /docs/ and the sidebar link.
  configureDocsNav(config.docs?.enabled !== false,);
  const handleNonApiRequest = createNonApiHandler(config.docs,);

  // ── Elysia app (handles routing + transforms) ──────────────
  const app = createApp({
    database,
    config,
    features,
    // Scheduler starts after runMigrations below, not inside createApp:
    // on a fresh DB the first cron tick must not race the schema.
    startScheduler: false,
    handleNonApiRequest,
    handleApiRequest,
  },);

  // ── Centralized response-header + dynamic-response policies ──
  // Applied to EVERY outgoing response via createRequestHandler.
  const responsePolicy = createResponsePolicy(config, logger, database,);

  // ── Browser PTY terminal (epic approach B) ────────────────
  // Native Bun websocket handler; an Elysia route cannot upgrade under
  // this Bun.serve shape. The gate runs after the readiness check so a
  // booting server still answers 503, never spawns a PTY.
  const terminalGateway = createTerminalGateway({
    config,
    database,
    logger,
    rootDir: process.cwd(),
  },);

  // ── Remote-media mesh room (Phase-0 P0-i) ─────────────────
  // Env-gated fail-closed: the gateway 404s both endpoints unless
  // REMOTE_MEDIA_ENABLED + provider=mesh; mount never bypasses that gate.
  const roomGateway = createRoomGateway({
    config: loadRemoteMediaConfig(),
    database,
    authConfig: config.auth,
    logger,
    // Room joins fail closed without this checker (see signaling.ts).
    // roomId IS the chatId; role is null (owner/participant/public arms apply).
    canJoinChat: async (userId, roomId,) => (await checkChatAccess(database, roomId, userId, null,)).ok,
  },);

  const combinedWebsocket = combineWebsocketHandlers(terminalGateway.websocket, roomGateway.websocket,);

  const handleRequest = createRequestHandler(app, config, logger, database, responsePolicy, {
    isUpgrade: isTerminalUpgradeRequest,
    gateway: terminalGateway,
  }, {
    isUpgrade: isRoomUpgradeRequest,
    isIce: isRoomIceRequest,
    gateway: roomGateway,
  },);

  // ── Readiness gate ─────────────────────────────────────────
  // The listener opens before plugins/seeds/assets are loaded, so early
  // traffic would hit unloaded routes or unserved assets. Every request
  // gets 503 until the boot work below finishes, so a readiness probe can
  // tell "booting" from "broken".
  let ready = false;
  const handleGatedRequest = async (
    request: Request,
    server?: Bun.Server<TerminalSocketData>,
  ): Promise<Response | undefined> => {
    if (!ready) {
      // Health probes must answer while boot continues: 503/pending from the
      // readiness route, 200 from liveness. Everything else stays gated.
      const path = new URL(request.url,).pathname;
      const health = config.observability?.health;
      if (
        !((health?.liveness && path === "/health/live") ||
          (health?.readiness && path === "/health/ready"))
      ) {
        return new Response("Server is starting", { status: 503, headers: { "Retry-After": "1", }, },);
      }
    }

    return handleRequest(request, server,);
  };

  await runMigrations(database,); // ensure DB schema ready before serving
  await runDataMigrations(database,); // row-level, after schema is final, before seeding

  // Parked asks live in the DB only so they survive a restart. No SSE client
  // is connected at boot, so hydration must not publish control frames.
  await hydratePendingMessages(database,);

  // Federation budgets live in in-process counters: reload the persisted rows
  // before the first peer-work request can reach the admission guard. Stays
  // AFTER migrations — a fresh DB has no budgets table yet.
  if (config.federation?.enabled === true && features.federation) {
    const { reloadPerformanceQuota, } = await import("../federation/performance-quota-store");
    await reloadPerformanceQuota({ database, enabled: true, },);
  }

  // Operator-configured peers become trusted registry rows before traffic
  // is served; never downgrades a trusted row, writes no token material.
  if (config.federation?.enabled === true && features.federation) {
    await bootstrapPeersFromConfig({ database, config, },);
  }

  // One boot-time catalog load, after the schema exists. The holder feeds
  // generation callers; the same rows feed the harness advisory tie-break.
  const characteristicTieBreak = config.generation?.routing?.characteristicTieBreak === true;
  const limitHitEventsEnabled = config.generation?.routing?.limitHitEvents === true;
  setLimitHitEventsEnabled(limitHitEventsEnabled,);
  // Ranking override policy (kill switches, pins, excludes, bans): one
  // boot-time holder so routing never reads system_config on the hot path.
  // Independent read-only queries: overlap them after migrations.
  const [catalogResult, rankingResult,] = await Promise.allSettled([
    loadCharacteristicsCatalog(database, { enabled: characteristicTieBreak, },),
    loadRankingOverrides(database,),
  ],);

  if (catalogResult.status === "rejected") { throw catalogResult.reason; }
  if (rankingResult.status === "rejected") { throw rankingResult.reason; }

  const characteristics = catalogResult.value;
  setRoutingCatalog(characteristics,);
  if (features.harness) {
    initHarnessRuntime(harnessAcp, undefined, { characteristics, characteristicTieBreak, },);
  }

  // Unclean-shutdown detection + startup integrity gate. On a fail verdict
  // this enters safe mode; the central request gate rejects writes.
  // Best-effort fs + a bounded PRAGMA quick_check; never blocks boot.
  runBootIntegrityGate(serverLogger,);

  // Startup health check — scan after the schema exists so the boot scan
  // populates model_capabilities before the first request.
  const { scanAllProviders, } = await import("../admin/provider-health");
  const { buildProviderFallbackMap, } = await import("../generation/providers/registry");
  const providerFallbacks = buildProviderFallbackMap(config,);
  const healthResults = await scanAllProviders(database, { fallbacks: providerFallbacks, },);
  const failedProviders: (typeof healthResults)[number][] = [];
  for (const p of healthResults) {
    if (p.status !== "healthy") { failedProviders.push(p,); }
  }

  const startLogger = getLogger();
  warnByokWithoutSecret(config, startLogger,);
  // The boot verdict is emitted once, after seeding, so the single boot scan's
  // failures aggregate into one structured warning.

  // Wire the durable background-job journal before any request can create an
  // in-flight job; stores write through it fire-and-forget from here on.
  setJobJournal(createJobJournal(database,),);

  // Sweep every durable in-flight store to a terminal state before seeding
  // and serving: no crash-orphaned row may stay in flight (never resumed).
  // Registry and failure semantics: ./restart-recovery.
  await runRestartRecovery(
    { database, logger: serverLogger, instanceSlug: resolveInstanceSlugOrNull(), },
    createBootReconcilers({ config, },),
  );

  // Replay daily maintenance missed while down once recovery has finished;
  // the durable marker prevents same-day/concurrent replays.
  await runCronCatchUp({ database, config, features, logger: serverLogger, jobs: defaultJobs(), },);

  // Cron scheduler starts only after the schema exists AND restart recovery
  // has swept crash-orphaned in-flight rows: createApp runs before migrations
  // in this boot sequence, and a first tick against a fresh/unrecovered DB
  // raced schema creation or in-flight recovery (missing-table / locked errors).
  startAppScheduler({ database, config, features, },);

  await seedDefaultActors(database, config,);

  // Demo autosetup observability: announce the passwordless demo account once
  // per boot (warn level) so operators see that the instance is in demo mode.
  // Gated on auth.demoAutoSetup (default true) AND solo mode actually being
  // active: required-auth runs never seed or use the demo solo user, so the
  // warning would lie there. No password/hash is logged.
  if (config.auth.demoAutoSetup === true && !config.auth.required) {
    serverLogger.warn(
      `Demo solo user enabled: username "${config.auth.demoUsername}" (admin-equivalent in solo mode); log in passwordlessly via POST /api/demo-login`,
    );
  }

  await seedHarnessModelCapabilities(database,); // codex/* + claude/* enrichment rows (idempotent)
  const effectiveSeeding = applyEnvironmentOverrides(config.seeding,);
  await seedConfiguredUsers(database, { ...config, seeding: effectiveSeeding, },);
  await seedConfiguredContent(database, effectiveSeeding, config.auth.required,);
  await seedDynamicContent(database,); // after user seeding: rows need a real owner_id

  // ── TLS certificates (fail closed) ─────────────────────────
  // Provisioned before any listener starts: when TLS is configured and the
  // certificates cannot be provisioned we fail closed instead of silently
  // downgrading to plaintext. Provisioning throws a classified error naming
  // OpenSSL and the platform install hint — propagate it verbatim.
  let tlsFiles: ReturnType<typeof ensureTlsCerts> = null;
  if (config.server.tls) {
    try {
      tlsFiles = ensureTlsCerts(config.server.tls,);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error,),);
      serverLogger.fatal(
        `TLS is configured but the certificates could not be provisioned — refusing to serve plaintext. ${failure.message}`,
        failure,
        { module: "server", tls: config.server.tls, },
      );

      throw new Error(
        `TLS certificates could not be provisioned — refusing to start without HTTPS. ${failure.message}`,
      );
    }
  }

  if (config.server.tls && !tlsFiles) {
    serverLogger.fatal(
      "TLS is configured but the certificates could not be provisioned — refusing to serve plaintext",
      new Error("TLS certificate provisioning failed",),
      { module: "server", tls: config.server.tls, },
    );

    throw new Error("TLS certificates could not be provisioned — refusing to start without HTTPS",);
  }

  // ── Bind address (one family, pinned) ──────────────────────
  // Bun resolves the host name itself and binds the FIRST address it gets:
  // a second instance on the same port then binds the NEXT address of the
  // same name instead of failing — a silent split across address families.
  // Resolving once and pinning one literal makes the second instance
  // collide with EADDRINUSE and land in the port-conflict path.
  const bindResolution = await bindAddressResult;
  if (!bindResolution.ok) { throw bindResolution.error; }
  const bindAddress = bindResolution.address;

  // Bun matches static routes before fetch (with automatic ETag/304), so
  // only content-hashed assets are allowlisted; an empty map is harmless.
  const staticRoutes = await buildStaticRoutes(resolveAssetRoots().publicDir,);

  // ── Start HTTP server ──────────────────────────────────────
  const httpServer = serve({
    port: config.server.port,
    hostname: bindAddress,
    routes: staticRoutes,
    fetch: (request, server,) => handleGatedRequest(request, server as unknown as Bun.Server<TerminalSocketData>,),
    websocket: combinedWebsocket,
  },);

  serverLogger.info(`HTTP  → http://${bindAddress}:${httpServer.port}`,);

  // ── HTTPS server (TLS certs configured or auto-generated) ─
  let httpsServer: ReturnType<typeof serve> | undefined;
  if (tlsFiles) {
    // No +443 heuristic: a port-0 boot must never bind privileged 443.
    const httpsPort = config.server.httpsPort ?? 0;
    httpsServer = serve({
      port: httpsPort,
      hostname: bindAddress,
      routes: staticRoutes,
      tls: { key: Bun.file(tlsFiles.key,), cert: Bun.file(tlsFiles.cert,), },
      fetch: (request, server,) => handleGatedRequest(request, server as unknown as Bun.Server<TerminalSocketData>,),
      websocket: combinedWebsocket,
    },);

    serverLogger.info(`HTTPS → https://${bindAddress}:${httpsServer.port}`,);
  }

  serverLogger.info(`Docs  → http://${bindAddress}:${httpServer.port}/docs/`,);

  // Publish the ports actually bound so origin derivation advertises the
  // real listeners (ephemeral binds included) instead of configured defaults.
  setAdvertisedBind({ httpPort: httpServer.port, httpsPort: httpsServer?.port, },);

  // Boot self-announce (D-5): enrol this instance on every registered
  // project + heartbeat. After listeners open so `instanceIdFor` sees the
  // bound port; fail-soft inside (never blocks/fails boot). Caps reuse the
  // federation-declared workload classes (the instance-state vocabulary).
  // Opt out with LOOP_LORE_NO_SELF_ANNOUNCE=1.
  const selfAnnounce = await startSelfAnnounce(database, {
    instanceId: instanceIdFor(config.server,),
    caps: declaredWorkloadClasses(config,),
  },);

  // Admin — seed system config defaults + wire DB log transport
  const { seedDefaults, } = await import("../admin/config");
  await seedDefaults(database, config,);
  // Apply persisted admin NSFW overrides (if any) so the toggle survives restart.
  await applyStoredNsfwConfig(database,);
  // Same for the age gate admin overrides (RA-13).
  await applyStoredAgeGateConfig(database,);
  // Same for the harness admin settings (ACP enable + ToS acknowledgements).
  await applyStoredHarnessSettings(database,);
  // Same for the inbound MCP/ACP studio settings (server switches + principal).
  await applyStoredInboundSettings(database,);
  // Repo-access tier override (default-deny when no stored row exists).
  await applyStoredRepoAccessSettings(database,);

  // ── Harness turn queue (TASK-harness-multi-agent-turn-queue) ────────
  // Composed only when the ACP integration is enabled (the same gate as
  // initHarnessRuntime): a disabled integration leaves the singleton unset
  // and the admin surface reads 503 — inert, never auto-anything. init runs
  // crash recovery first (a turn found `running` died with the previous
  // process → failed `interrupted`), then pumps, so `queued` rows left by a
  // previous process resume here; the dispatch gate re-judges every turn at
  // run time under the enqueueing principal.
  if (harnessAcp.enabled && features.harness) {
    initHarnessTurnQueue({
      database,
      runtime: getHarnessRuntime,
      maxConcurrent: config.harness.queue?.maxConcurrent,
      rateLimit: config.harness.queue?.rateLimit,
    },);

    await refreshHarnessGradingScores(database,);
  }

  // Boot health already ran once after migrations; nothing between the scan
  // and here changes the provider registry, so reuse its verdict (no rescan).
  const failedProviderNames = Array.from(new Set(failedProviders.map((p,) => p.name),),);
  const providerCount = new Set(healthResults.map((p,) => p.name),).size;

  if (failedProviders.length > 0) {
    startLogger.warn("providers unreachable on startup", {
      module: "server",
      failedProviders: failedProviderNames,
    },);
  } else {
    startLogger.info("all providers healthy", {
      module: "server",
      count: providerCount,
    },);
  }

  if (config.logging.dbEnabled) {
    const { DBTransport, } = await import("../logger/transports/db");
    logger.addTransport(new DBTransport(database,),);
  }

  // ── Watch domain config files for live reload ────────────
  // FSWatcher over `<cwd>/configs/*.toml|*.yaml`; on change, the in-memory
  // Config instance is reloaded via loadConfig() so handlers pick up new values
  // without a process restart. Restart-required keys (REQUIRES_RESTART_KEYS in
  // src/admin/config.ts) still need a full restart — those are surfaced to
  // the admin UI by `GET /api/admin/config-schema`.
  let domainConfigWatcher: { close(): void } | undefined;
  const configsDir = domainConfigsDir(process.cwd(), process.env.LOOP_LORE_CONFIG ?? null,);
  try {
    const { existsSync, } = await import("node:fs");
    if (existsSync(configsDir,)) {
      const { watchDomainConfigs, stopWatchingDomainConfigs, } = await import("../config/hot-reload");
      domainConfigWatcher = watchDomainConfigs(configsDir, (domain: string, updated: Config,) => {
        logger.info(`domain config reloaded: ${domain}`, { module: "hot-reload", domain, },);
        // Diff against the previous snapshot, classify changed paths, and
        // re-apply the hot-applicable ones to live consumers. Restart-required
        // paths are flagged on the change and surfaced by the admin API.
        applyConfigChange(domain, updated,);
      },);

      (domainConfigWatcher as { __close?: () => void }).__close = () =>
        stopWatchingDomainConfigs(
          domainConfigWatcher as ReturnType<typeof watchDomainConfigs>,
        );
    }
  } catch (error) {
    logger.warn(`failed to start domain config watcher: ${asError(error,).message}`, { module: "hot-reload", },);
  }

  // ── Telemetry retention cleanup ──────────────────────────
  // Owned by the cron scheduler (`telemetry.retention` job, started after
  // migrations above). No direct call here.

  // ── Background init (character templates + external AI servers) ──
  const backgroundServices = await initBackgroundServices(database, config, serverLogger, serverManager,);

  // Release hooks compose from the manager's live instances, rebuilt per render.
  setVideoBackendInstances(() => serverManager.active);
  // The lazy deferred-video pump runs on status/submit reads; give it the
  // real global hold so a paused operator parks due jobs instead of
  // resuming renders.
  setVideoJobPumpHoldCheck(() => isGenerationHeld(database,));

  // ── Load all plugins (core → community → local) ──────
  // `authRequired` lets the loader warn when a plugin's `requiresAuth` /
  // `permissions` cannot be enforced (solo mode auto-authenticates everyone
  // as the `solo` super-user).
  if (features.plugins) {
    await loadAllPlugins(database, { authRequired: config.auth.required, roots: config.plugins?.roots, },);
  }

  // ── Pre-compress static assets + hash-inject HTML ──────
  // Backgrounded: the build is async and would otherwise hold the listener
  // after it opened. /health/ready reports frontend.build pending until done.
  void initAssetCompression(logger,).catch((error: unknown,) => {
    logger.error("asset compression failed", error instanceof Error ? error : undefined, {
      module: "server",
    },);
  },);

  // Plugins and seeds are ready — open the traffic gate.
  ready = true;
  setStartupReady();

  // ── stdio-proxy listener (Design B) ──────────────────────────
  // Local-only relay target for `--proxy` stdio shims (see
  // maybeStartStdioProxyListener): starts only when an inbound server is
  // enabled, and never reads stdio itself.
  const stdioProxy = features.harness
    ? await maybeStartStdioProxyListener(database, config,)
    : undefined;

  // One-line boot readiness summary (TASK-boot-readiness-summary): check ids
  // + ok/off only, never values, hints, or paths. The promotion field reports
  // ensureFirstBootPiiSecrets' actual outcome (via its last-outcome register),
  // never re-inferred env flags. Dynamic import keeps the boot graph lazy
  // like the provider/materialize imports above.
  try {
    const { setupChecks, } = await import("../routes/setup/checks");
    const { buildBootReadinessSummary, } = await import("./boot-readiness");
    const { getLastFirstBootPromotion, } = await import("../config/load/first-boot");
    serverLogger.info(
      buildBootReadinessSummary(await setupChecks(config, database,), getLastFirstBootPromotion(),),
    );
  } catch {
    serverLogger.info("setup readiness: unknown (checks unavailable)",);
  }

  // ── Start liveliness probes for managed servers ──────────
  serverManager.startLivenessProbes();

  // ── Shutdown wiring ───────────────────────────────────────
  registerShutdownHandlers({
    domainConfigWatcher,
    backgroundServices,
    serverManager,
    stdioProxy,
    httpServer,
    httpsServer,
    logger,
    instanceLock,
    selfAnnounce,
  }, {
    // Under supervision an uncaught exception must stay a hard crash so the
    // watchdog sees the non-zero exit. Signal-triggered clean exits are intact.
    installCrashHandlers: watchdogBootMode(process.env,) !== "child",
  },);
}
