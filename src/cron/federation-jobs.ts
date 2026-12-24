// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Federation cron jobs (gossip poll, resync, outbox drain, storage
 * reconcile) — cohesive move out of `jobs.ts` to keep the catalog
 * module within its size budget; `defaultJobs` spreads these in the
 * original registration order.
 */
import type { Config, } from "../config/schema";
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
 * The federation job slice of the default catalog.
 * @returns CronJobDef[]
 */
export function federationJobs(): CronJobDef[] {
  return [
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
            return await ingestGossipInstanceProjects(database, senderInstanceId, entries, opts,);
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
  ];
}
