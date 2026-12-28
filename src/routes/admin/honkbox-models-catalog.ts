// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox model-lifecycle admin route registrations (L1 reads plus cycle
 * 2b/3/4 catalog and download proxies). Split from `honkbox-models.ts` so the
 * shared scrubbed view/handler core and the route surface stay cohesive.
 */
import { Elysia, t, } from "elysia";
import {
  AdminHonkboxCatalogSearchQuery,
  AdminHonkboxDownloadCreateBody,
  AdminHonkboxProvenanceRefreshBody,
  ErrorResponse,
} from "../../validation/schemas";
import {
  AdminHonkboxDownloadVerifyBody,
  handleCatalogDetail,
  handleCatalogSearch,
  handleDownloadCancel,
  handleDownloadCreate,
  handleDownloadVerify,
  handleRead,
  HonkboxModelReadResponse,
  type HonkboxModelsRouteOpts,
  type ParamCtx,
} from "./honkbox-models";

const READ_RESPONSE = { 200: HonkboxModelReadResponse, 403: ErrorResponse, };

/**
 * Honkbox model-lifecycle admin plugin (L1 reads plus cycle 2b/3/4 proxies).
 * @param opts - shared admin options plus optional test seams
 * @param prefix - mount prefix; the v1 surface passes "/api/v1"
 * @returns the Elysia plugin
 */
export function honkboxModelsRoutes(opts: HonkboxModelsRouteOpts, prefix = "/api/v1",) {
  return new Elysia({ name: "admin-honkbox-models", },)
    .get(
      `${prefix}/admin/honkbox/models`,
      (ctx,) => handleRead(ctx, opts, "models", (bridge,) => bridge.listModels(),),
      {
        detail: {
          summary: "List honkbox installed models",
          description: "Read-only L1 bridge read; unavailable is reported in-band, never as fake-empty success.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/catalog`,
      (ctx,) => handleRead(ctx, opts, "catalog", (bridge,) => bridge.listCatalog(),),
      {
        detail: {
          summary: "List honkbox curated catalog",
          description: "Read-only L1 bridge read; unavailable is reported in-band.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/fit`,
      (ctx,) => handleRead(ctx, opts, "fit", (bridge,) => bridge.getFit(),),
      {
        detail: {
          summary: "Read honkbox host fit advice",
          description: "Fit is advice for the honkbox host, not loop-lore ranking. Read-only.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/models/:slug/fit`,
      (ctx,) => handleRead(ctx, opts, "modelFit", (bridge, slug,) => bridge.getModelFit(slug,),),
      {
        detail: {
          summary: "Read honkbox fit for one model slug",
          description: "Read-only L1 bridge read; gated on advertised model fit.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/downloads`,
      (ctx,) => handleRead(ctx, opts, "downloads", (bridge,) => bridge.listDownloads(),),
      {
        detail: {
          summary: "List honkbox download jobs",
          description: "Read-only L1 bridge read of server-side download jobs; creates nothing.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/downloads/:id`,
      (ctx,) => handleRead(ctx, opts, "download", (bridge, id,) => bridge.getDownload(id,),),
      {
        detail: {
          summary: "Read one honkbox download job",
          description: "Read-only L1 bridge read; gated on advertised download providers.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/model-catalog/search`,
      (ctx,) => handleCatalogSearch(ctx, opts,),
      {
        detail: {
          summary: "Search the honkbox remote model catalog",
          description:
            "Cycle 2b proxy read; gated on advertised model_catalog_search sources. Unavailable is reported in-band.",
          tags: ["Admin", "Integrations",],
        },
        query: AdminHonkboxCatalogSearchQuery,
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/model-catalog/:source/*`,
      (ctx,) => handleCatalogDetail(ctx, opts,),
      {
        detail: {
          summary: "Read one honkbox remote catalog model",
          description:
            "Cycle 2b proxy read; the model id (owner/name) rides the wildcard segment. Gated on advertised sources.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/downloads`,
      (ctx,) => handleDownloadCreate(ctx, opts,),
      {
        detail: {
          summary: "Create a honkbox managed download",
          description:
            "Cycle 3 proxy write; gated on an advertised implemented provider (and the dryRun flag for dry-run plans). tokenEnv is a name only. Progress is polled via the GET download reads; no SSE.",
          tags: ["Admin", "Integrations",],
        },
        body: AdminHonkboxDownloadCreateBody,
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/downloads/verify`,
      (ctx,) => handleDownloadVerify(ctx, opts,),
      {
        detail: {
          summary: "Verify one honkbox managed download file",
          description:
            "Cycle 3 proxy read; re-hashes one confined managed path upstream. The verdict path is scrubbed from the response.",
          tags: ["Admin", "Integrations",],
        },
        body: AdminHonkboxDownloadVerifyBody,
        response: READ_RESPONSE,
      },
    )
    .delete(
      `${prefix}/admin/honkbox/downloads/:id`,
      (ctx,) => handleDownloadCancel(ctx, opts,),
      {
        detail: {
          summary: "Cancel a honkbox managed download",
          description:
            "Cycle 3 proxy write; gated on the advertised cancel flag. Upstream 204/404/409 statuses pass through.",
          tags: ["Admin", "Integrations",],
        },
        response: {
          204: t.Void(),
          400: HonkboxModelReadResponse,
          403: ErrorResponse,
          404: HonkboxModelReadResponse,
          409: HonkboxModelReadResponse,
          502: HonkboxModelReadResponse,
        },
      },
    )
    .post(
      `${prefix}/admin/honkbox/models/refresh`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "refreshModels", (bridge,) => bridge.refreshModels(),),
      {
        detail: {
          summary: "Re-scan the honkbox model registry",
          description:
            "Lifecycle mutator; gated on the advertised model_lifecycle refresh flag. Idempotent re-scan returning the fresh catalog.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .delete(
      `${prefix}/admin/honkbox/models/:slug`,
      (ctx,) =>
        handleRead(ctx as unknown as ParamCtx, opts, "deleteModel", (bridge, slug,) => bridge.deleteModel(slug,),),
      {
        detail: {
          summary: "Delete one honkbox model",
          description:
            "Lifecycle mutator; gated on the advertised delete flag. Permanent upstream removal - a resident/busy model is refused (409 in-band).",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/models/:slug/unload`,
      (ctx,) =>
        handleRead(ctx as unknown as ParamCtx, opts, "unloadModel", (bridge, slug,) => bridge.unloadModel(slug,),),
      {
        detail: {
          summary: "Unload one resident honkbox model",
          description:
            "Lifecycle mutator; gated on the advertised unload flag. A pinned or leased model is refused (409 in-band).",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/catalog/provenance/refresh`,
      (ctx,) =>
        handleRead(
          ctx as unknown as ParamCtx,
          opts,
          "refreshProvenance",
          (bridge,) => bridge.refreshProvenance(ctx.body ?? undefined,),
        ),
      {
        detail: {
          summary: "Refresh honkbox model provenance metadata",
          description:
            "Lifecycle mutator; gated on the advertised refresh flag. Bounded remote identity lookup by verified local hash; slugs omitted means every entry.",
          tags: ["Admin", "Integrations",],
        },
        body: AdminHonkboxProvenanceRefreshBody,
        response: READ_RESPONSE,
      },
    );
}
