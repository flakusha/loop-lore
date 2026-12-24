// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 449
// Single built-in job catalog for the cron scheduler.
// src/cron/jobs.ts — Built-in job catalog for the cron scheduler.
//
// Each job is a thin body over an existing service entry point; timing and
// lifecycle belong to the registry. Bodies stay import-lazy (dynamic import)
// so loading the catalog never pulls heavy service graphs eagerly.

import type { Config, } from "../config/schema";
import { safeJsonStringify, } from "../utils";
import { defineJob, } from "./registry";
import type { CronJobDef, } from "./types";

/**
 * Per-origin TLS trust overrides, shared by the gossip, resync, and outbox
 * jobs — each hands the same map to its federation service entry point.
 * @param config
 * @returns Trust overrides keyed by peer origin.
 */
function trustByOriginOf(config: Config,): Record<string, Config["federation"]["peers"][number]["trust"]> {
  const trustByOrigin: Record<string, Config["federation"]["peers"][number]["trust"]> = {};
  for (const peer of config.federation.peers) {
    trustByOrigin[peer.origin] = peer.trust;
  }

  return trustByOrigin;
}

/**
 * The default job set wired by `startScheduler` when no explicit list is
 * given. Cadences mirror the ad-hoc timers they replace.
 * @returns CronJobDef[]
 */
export function defaultJobs(): CronJobDef[] {
  return [
    defineJob({
      name: "integrity.check",
      schedule: "*/5 * * * *",
      enabled: true,
      run: async ({ logger, },) => {
        const { runScheduledIntegrityCheck, } = await import("../integrity/scheduled-check");
        return runScheduledIntegrityCheck(logger,);
      },
    },),
    defineJob({
      name: "telemetry.retention",
      schedule: "0 3 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, },) => {
        const { runRetentionCleanup, } = await import("../telemetry/cleanup");
        await runRetentionCleanup(database,);
      },
    },),
    defineJob({
      name: "chat.unread-reconcile",
      schedule: "10 4 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, },) => {
        const { runUnreadReconcile, } = await import("../chat/service/unread-reconcile");
        await runUnreadReconcile(database,);
      },
    },),
    defineJob({
      name: "logs.retention",
      schedule: "30 3 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, },) => {
        const { runLogRetentionCleanup, } = await import("../logger/retention");
        await runLogRetentionCleanup(database,);
      },
    },),
    defineJob({
      name: "chat.archive-expiration",
      schedule: "0 3 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, logger, },) => {
        const { runArchiveExpirationGc, } = await import("../gc/archive-expiration");
        const summary = await runArchiveExpirationGc(database, { logger, },);
        logger.info("archive gc complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "async.offload",
      schedule: "*/5 * * * *",
      enabled: true,
      run: async ({ database, config, },) => {
        const { runOffloadPass, } = await import("../async/offload");
        const { createAsyncStore, } = await import("../async/store");
        const store = createAsyncStore(database,);
        const offload = config.cron.asyncOffload;
        return runOffloadPass(database, {
          minAgeMs: offload.minAgeMinutes * 60 * 1000,
          ttlMs: offload.ttlHours * 60 * 60 * 1000,
          maxInlineBytes: store.config.maxInlineBytes,
          deleteExpiredAfterMs: offload.deleteExpiredAfterHours * 60 * 60 * 1000,
          maxDirBytes: offload.maxDirBytes,
        },);
      },
    },),
    defineJob({
      name: "assets.lifecycle",
      schedule: "30 4 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, config, logger, },) => {
        const { runAssetLifecycle, } = await import("../assets/lifecycle");
        const summary = await runAssetLifecycle({ database, uploadDir: config.assets.uploadDir, },);
        logger.info("asset lifecycle pass complete", {
          module: "cron",
          archived: summary.archived.length,
          deleted: summary.deleted.length,
          orphans: summary.orphans.length,
          quotaEvicted: summary.quotaEvicted.length,
        },);

        return summary;
      },
    },),
    defineJob({
      name: "crypto.key-rotation-check",
      schedule: "0 4 * * *",
      enabled: true,
      run: async ({ database, config, logger, },) => {
        const rotationDays = config.encryption.keyRotationDays ?? 0;
        if (rotationDays <= 0) { return { skipped: "keyRotationDays = 0", }; }
        const { runAutoRotation, } = await import("../crypto/key-rotation");
        const summary = await runAutoRotation(database, rotationDays,);
        logger.info("key rotation check complete", { module: "cron", summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "memory.decay",
      schedule: "@hourly",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { applyDecay, } = await import("../memory/purge");
        const affected = await applyDecay(database,);
        logger.info("memory decay complete", { module: "cron", affected, },);
        return { affected, };
      },
    },),
    defineJob({
      name: "memory.purge",
      schedule: "0 5 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, logger, },) => {
        // Soft-mark only; hard delete stays an explicit config opt-in.
        const { purgeStaleMemories, } = await import("../memory/purge");
        const result = await purgeStaleMemories(database,);
        // Same daily pass bounds the audit log the injection history reads.
        const { purgeAuditLog, } = await import("../memory/audit");
        const auditDeleted = await purgeAuditLog(database,);
        logger.info("memory purge complete", { module: "cron", ...result, auditDeleted, },);
        return { ...result, auditDeleted, };
      },
    },),
    defineJob({
      name: "memory.embed-backfill",
      schedule: "20 * * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { backfillMemoryEmbeddings, } = await import("../memory/embeddings-backfill");
        const summary = await backfillMemoryEmbeddings(database,);
        logger.info("memory embedding backfill complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "rag.embed-backfill",
      schedule: "35 * * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { backfillRagEmbeddings, } = await import("../rag/ingest/backfill");
        const { embedText, } = await import("../memory/embed-provider");
        const summary = await backfillRagEmbeddings(database, embedText,);
        logger.info("rag embedding backfill complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "rag.asset-sync",
      schedule: "50 * * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { syncAssetTexts, } = await import("../rag/ingest/asset-producer");
        const summary = await syncAssetTexts(database,);
        logger.info("rag asset text sync complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "federation.gossip",
      schedule: "* * * * *",
      enabled: true,
      run: async ({ config, database, features, logger, },) => {
        if (!features.federation || !config.federation.enabled) { return { skipped: "federation.disabled", }; }
        const { getGossipService, publicOriginOf, } = await import("../federation/gossip");
        const trusted = config.federation.peers.map((peer,) => peer.origin);
        const trustByOrigin = trustByOriginOf(config,);

        const service = getGossipService({
          seeds: config.federation.seeds,
          trusted,
          trustByOrigin,
          selfOrigin: publicOriginOf(config.server,),
          // eslint-disable-next-line local/options-object-params -- seam shape is the positional GossipServiceOptions signature (sender, entries, opts)
          ingestInstanceProjectEntries: async (senderInstanceId, entries, opts,) => {
            const { ingestGossipInstanceProjects, } = await import("../projects/project-service");
            await ingestGossipInstanceProjects(database, senderInstanceId, entries, opts,);
          },
          pruneStaleInstanceProjects: async () => {
            const { pruneStaleInstanceProjects, } = await import("../projects/project-service");
            return pruneStaleInstanceProjects(database,);
          },
        },);

        service.start();
        const summary = await service.pollOnce();
        logger.info("federation gossip poll complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "federation.resync",
      schedule: "@hourly",
      enabled: true,
      // Lazy like the gossip body above: keeps coordinator out of the import graph until the job fires.
      run: async ({ config, database, features, logger, },) => {
        if (!features.federation || !config.federation.enabled) { return { skipped: "federation.disabled", }; }
        const { runResyncPass, } = await import("../federation/coordinator");
        const { sweepExpiredReservations, } = await import("../federation/sharing");

        const summary = await runResyncPass(database, { trustByOrigin: trustByOriginOf(config,), },);
        const expired = await sweepExpiredReservations(database,);
        logger.info("federation resync pass complete", { module: "cron", ...summary, expired, },);
        return { ...summary, expired, };
      },
    },),
    defineJob({
      name: "federation.outbox-drain",
      schedule: "*/2 * * * *",
      enabled: true,
      run: async ({ config, database, features, logger, },) => {
        if (!features.federation || !config.federation.enabled) { return { skipped: "federation.disabled", }; }
        const { runMeshOutboxPass, } = await import("../federation/outbox");

        const summary = await runMeshOutboxPass(database, {
          trustByOrigin: trustByOriginOf(config,),
          meshPsk: config.federation.meshPsk,
        },);

        logger.info("federation outbox drain complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "federation.storage-reconcile",
      schedule: "@hourly",
      enabled: true,
      run: async ({ config, database, features, logger, },) => {
        if (!features.federation || !config.federation.enabled) { return { skipped: "federation.disabled", }; }
        const { reconcileStorageUsage, } = await import("../federation/storage-reconcile");

        const report = await reconcileStorageUsage({
          database,
          uploadDir: config.assets.uploadDir,
        },);

        if (report.status === "in-sync") {
          logger.info("storage reconcile complete", {
            module: "cron",
            dbBytes: report.dbBytes,
            diskBytes: report.diskBytes,
          },);
        }

        return {
          status: report.status,
          dbBytes: report.dbBytes,
          diskBytes: report.diskBytes,
          vanished: report.vanishedIds.length,
          orphans: report.orphanPaths.length,
        };
      },
    },),
    defineJob({
      name: "providers.health-rescan",
      schedule: "*/15 * * * *",
      enabled: true,
      run: async ({ config, database, logger, },) => {
        const { scanAllProviders, } = await import("../admin/provider-health");
        const { buildProviderFallbackMap, } = await import("../generation/providers/registry");
        const results = await scanAllProviders(database, { fallbacks: buildProviderFallbackMap(config,), },);
        const failed = results.filter((r,) => r.status !== "healthy").map((r,) => r.name);
        if (failed.length > 0) {
          logger.warn("providers unreachable on rescan", { module: "cron", failed, },);
        }

        return { checked: results.length, failed, };
      },
    },),
    defineJob({
      name: "autonomy.world-tick",
      // Every minute. Per-world cadence is NOT set here: the scheduler
      // reads each world's resolved `tickIntervalMs` and skips any world
      // whose `next_tick_at` cursor has not arrived. This job only pumps
      // the due-set selection.
      schedule: "* * * * *",
      enabled: true,
      run: async ({ database, config, logger, },) => {
        const { AutonomyScheduler, } = await import("../autonomy/scheduler");
        const { createBdiDispatch, } = await import("../autonomy/dispatch/bdi-dispatch");
        const { createTravelDispatch, } = await import("../autonomy/dispatch/travel-dispatch");
        const { createDiscoveryTradeDispatch, } = await import("../autonomy/dispatch/discovery-trade-dispatch");
        const { createWorkflowDagDispatch, } = await import("../autonomy/dispatch/workflow-dag-dispatch");
        const { createGmBeatDispatch, } = await import("../autonomy/dispatch/gm-beat-dispatch");
        const { createGm, } = await import("../routes/story-orchestration/helpers");
        // Discovery reads travel_parties.status, so it runs AFTER travel —
        // otherwise an arrival on this tick is reported one tick late.
        const dag = createWorkflowDagDispatch();
        const result = await new AutonomyScheduler(database, {
          dispatch: [
            createBdiDispatch({ db: database, },),
            createTravelDispatch(),
            createDiscoveryTradeDispatch(),
            dag.dispatch,
            createGmBeatDispatch({
              createGm: (chat,) => createGm(database, config, chat.id, chat.gmConfig, chat.createdBy,),
            },),
          ],
        },).tickOnce();

        // Retention cuts on the persisted tick cursor, not the wall clock:
        // a replay's dedupe key still names the tick it originally ran on.
        // Import-lazy like every job body here: a static import would pull
        // the discovery graph into every cron catalog load.
        const { pruneWorldEvents, } = await import("../rpg/world-discovery/events");
        const { discoveryDb, } = await import("../rpg/world-discovery/types");
        const cursor = await database
          .selectFrom("world_simulation_state",)
          .select("tick_count",)
          .orderBy("tick_count", "desc",)
          .executeTakeFirst();

        const pruned = await pruneWorldEvents(discoveryDb(database,), cursor?.tick_count ?? 0,);
        if (pruned > 0) {
          logger.info("world event prune complete", { module: "cron", pruned, },);
        }

        if (result.dueWorldIds.length > 0) {
          logger.info("autonomy world tick complete", { module: "cron", ...result, },);
        }

        return result;
      },
    },),
    defineJob({
      name: "locations.tick",
      schedule: "*/2 * * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { TravelTickEngine, nextTravelTickIndex, } = await import("../locations/travel-engine");
        const engine = new TravelTickEngine(database,);
        // Logical tick counter from the event log — never the wall clock:
        // Date.now() keys collide across retries and restarts, and a
        // reused dedupe_key silently drops arrival events.
        const summary = await engine.tick({ elapsedSeconds: 120, tickIndex: await nextTravelTickIndex(database,), },);
        logger.info("travel tick complete", { module: "cron", ...summary, },);
        return summary;
      },
    },),
    defineJob({
      name: "chat.scheduled",
      // Every minute so a due message lands inside the ticket's 1min window.
      schedule: "* * * * *",
      enabled: true,
      run: async ({ database, config, logger, },) => {
        const { dispatchDue, } = await import("../chat/scheduled");
        return dispatchDue(database, config, { logger, },);
      },
    },),
    defineJob({
      name: "nsfw.status-sweep",
      schedule: "*/15 * * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { sweepExpiredEffects, } = await import("../rpg/status-effects");
        const deleted = await sweepExpiredEffects(database,);
        logger.info("nsfw status sweep complete", { module: "cron", deleted, },);
        return { deleted, };
      },
    },),
    defineJob({
      name: "models.rankings-prune",
      schedule: "0 3 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ database, logger, },) => {
        const { pruneRankings, } = await import("../models/rankings");
        const deleted = await pruneRankings(database,);
        logger.info("ranking prune complete", { module: "cron", deleted, },);
        return { deleted, };
      },
    },),
    defineJob({
      name: "models.news-poll",
      // Six-hour cadence matches NEWS_REFRESH_MS in src/models/news.ts.
      schedule: "0 */6 * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { pollAllFeeds, } = await import("../models/news");
        const total = await pollAllFeeds(database,);
        logger.info("news poll complete", { module: "cron", total, },);
        return { total, };
      },
    },),
    defineJob({
      name: "models.reaction-grade",
      // Hourly recomputation; each run appends one row per model, so
      // history accumulates. Pruned by models.rankings-prune.
      schedule: "0 * * * *",
      enabled: true,
      run: async ({ database, config, logger, },) => {
        const { gradeModelsFromReactions, } = await import("../models/reaction-grade");
        const graded = await gradeModelsFromReactions(database,);
        const { aggregateNsfwRankings, } = await import("../models/ranking-nsfw");
        const nsfwRanked = await aggregateNsfwRankings(database, {
          enabled: config.generation?.routing?.nsfwRanking === true,
        },);

        // Lazy: jobs catalog stays import-lazy to avoid boot cycles.
        const { refreshHarnessGradingScores, } = await import("../integrations/harness/runtime");
        await refreshHarnessGradingScores(database,);
        logger.info("reaction grading complete", { module: "cron", graded, nsfwRanked, },);
        return { graded, nsfwRanked, };
      },
    },),
    defineJob({
      name: "models.global-import",
      // Daily board pull; per-source next_refresh_after gates the
      // network. Idempotent — re-runs write nothing new.
      schedule: "0 4 * * *",
      enabled: true,
      run: async ({ database, logger, },) => {
        const { importAllBoards, } = await import("../models/boards-registry");
        const written = await importAllBoards(database,);
        // Lazy: jobs catalog stays import-lazy to avoid boot cycles.
        const { refreshHarnessGradingScores, } = await import("../integrations/harness/runtime");
        await refreshHarnessGradingScores(database,);
        logger.info("global boards import complete", { module: "cron", written, },);
        return { written, };
      },
    },),
    defineJob({
      name: "models.shadow-grade",
      // Hourly cadence matches the other grading jobs. Default-off: the
      // grading kill-switch AND this job override must both opt in.
      schedule: "0 * * * *",
      enabled: false,
      run: async ({ database, logger, },) => {
        const { runShadowGradingFromAttempts, } = await import("../models/grading-shadow");
        const { created, stats, } = await runShadowGradingFromAttempts(database, {
          rubricVersion: "cron-shadow-v1",
        },);

        logger.info("shadow grading complete", {
          module: "cron",
          created,
          observations: stats.observations,
          skipped: stats.skipped,
          groups: stats.groups,
          characteristics: stats.characteristics,
        },);

        return { created, stats, };
      },
    },),
    defineJob({
      name: "rsi.failure-cluster-mining",
      schedule: "0 4 * * 0",
      enabled: true,
      // Lazy like every other catalog job: keeps report/watchdog graphs out of boot.
      // Fire-and-forget — never throw into the scheduler.
      run: async ({ database, logger, },) => {
        try {
          const { listPersistentFailureClusters, } = await import("../harness/reports");
          const { groupFailureClusters, } = await import("../server/watchdog/cluster-miner");
          const { resolveInstanceSlug, } = await import("../config/state-dir");
          const rows = await listPersistentFailureClusters(database, {
            instanceId: resolveInstanceSlug(process.env,),
          },);

          const clusters = groupFailureClusters(rows,);
          const reportPath = `.tmp/rsi/failure-clusters-${new Date().toISOString().slice(0, 10,)}.json`;
          const serialized = safeJsonStringify(clusters, 2,);
          if (!serialized.ok) { throw serialized.error; }
          await Bun.write(reportPath, serialized.value,);
          logger.info("failure cluster mining complete", { module: "cron", count: clusters.length, reportPath, },);
          return { count: clusters.length, reportPath, };
        } catch (error) {
          logger.warn("failure cluster mining failed", { module: "cron", error: String(error,), },);
        }
      },
    },),
    defineJob({
      name: "rag-extract.cleanup",
      schedule: "15 * * * *",
      enabled: true,
      run: async ({ logger, },) => {
        const { pruneRagExtractTemp, } = await import("../rag/extract-retention");
        const summary = pruneRagExtractTemp();
        if (summary.pruned > 0) {
          logger.info("rag-extract cleanup complete", { module: "cron", ...summary, },);
        }

        return summary;
      },
    },),
  ];
}
