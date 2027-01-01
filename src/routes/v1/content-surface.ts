// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * v1 contentSurface barrel (split out: one Elysia chain per file keeps TS2589 away).
 */
import { Elysia, } from "elysia";
import { loraRoutes, } from "../../../src/generation/lora/routes";
import type { RegisterPluginsOpts, } from "../../app/register-plugins";
import { assetRoutes, } from "../../assets/controller";
import { mattingRoutes, } from "../../assets/matting-routes";
import { featuresForOpts, } from "../../features/surface";
import { generationRoutes, } from "../../generation/controller";
import { registerBackupRoutes, } from "../../generation/controller-admin";
import { imageEditRoutes, } from "../../image-edit/routes";
import { embedText, } from "../../memory/embed-provider";
import { personaRoutes, } from "../../personas/controller";
import { activityRoutes, } from "../activity";
import { activityStreamRoutes, } from "../activity-stream";
import { analyticsRoutes, } from "../analytics";
import { assetFaceAnchorRoutes, } from "../asset-face-anchor";
import { assetReviewRoutes, } from "../asset-reviews";
import { assetTagRoutes, } from "../asset-tags";
import { assetsRoutes, } from "../assets";
import { blogRoutes, } from "../blog";
import { comfyuiBuilderRoutes, } from "../comfyui-builder";
import { comparisonsExportRoutes, } from "../comparisons-export";
import { generationCompareRoutes, } from "../generation/compare";
import { gifSearchRoutes, } from "../gifs/search";
import { modelComparisonsRoutes, } from "../model-comparisons";
import { modelComparisonsAnalyticsRoutes, } from "../model-comparisons-analytics";
import { notificationsRoutes, } from "../notifications";
import { nsfwRoutes, } from "../nsfw";
import { nsfwModerationRoutes, } from "../nsfw-moderation";
import { proactiveMessagingRoutes, } from "../proactive-messaging";
import { ragRoutes, } from "../rag";
import { promptTemplateRoutes, } from "../templates";

/**
 * @param {RegisterPluginsOpts} opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { lora: { discover: { ...; }; }; }; } & ... 121 more ... & { ...; }, { ...; }, { ...; } & { ...; }>}
 */
export function contentSurface(opts: RegisterPluginsOpts,) {
  const { database, config, } = opts;
  const handleOpts = { database, config, };
  const prefix = "/api/v1";
  const features = featuresForOpts(opts,);
  const app = new Elysia({ name: "v1-content", },);
  if (features.generation) {
    // ── Generation & assets ──────────────────────────────────
    app
      .use(generationRoutes({ database, config, }, prefix,),)
      .use(loraRoutes({ config, }, prefix,),)
      .use(assetRoutes({ database, config, }, prefix,),)
      .use(assetsRoutes(handleOpts, prefix,),)
      .use(assetFaceAnchorRoutes(handleOpts, prefix,),)
      .use(mattingRoutes({ database, config, }, prefix,),)
      .use(assetTagRoutes({ database, }, prefix,),)
      .use(assetReviewRoutes({ database, }, prefix,),)
      .use(gifSearchRoutes(handleOpts, prefix,),)
      .use(imageEditRoutes({ database, }, prefix,),)
      .use(comfyuiBuilderRoutes({ database, }, prefix,),)
      .use(generationCompareRoutes({ config, database, }, prefix,),);
  }

  if (features.backups) {
    registerBackupRoutes(app, { database, config, prefix, },);
  }

  // ── Social / content ─────────────────────────────────────
  app
    .use(personaRoutes({ database, }, prefix,),)
    .use(nsfwRoutes(handleOpts, prefix,),)
    .use(nsfwModerationRoutes(handleOpts, prefix,),)
    .use(activityRoutes(handleOpts, prefix,),)
    .use(activityStreamRoutes(handleOpts, prefix,),)
    .use(notificationsRoutes(handleOpts, prefix,),)
    .use(proactiveMessagingRoutes(handleOpts, prefix,),)
    .use(blogRoutes({ database, }, prefix,),)
    .use(analyticsRoutes({ database, }, prefix,),)
    .use(modelComparisonsRoutes({ database, }, prefix,),)
    .use(modelComparisonsAnalyticsRoutes({ database, }, prefix,),)
    .use(comparisonsExportRoutes({ database, }, prefix,),)
    .use(promptTemplateRoutes({ database, }, prefix,),)
    .use(ragRoutes({ database, config, embed: embedText, }, prefix,),);

  return app;
}
