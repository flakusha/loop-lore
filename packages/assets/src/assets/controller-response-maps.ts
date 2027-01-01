// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { t, } from "elysia";
import { ErrorResponse, } from "../../../../src/validation/schemas";

/**
 * Response contracts for `assetRoutes` in controller.ts, kept in a sibling
 * module so the controller stays inside its `size-allow: 625` code-line budget.
 * Elysia 1.4.33 skips response validation for `Response` returns; these maps
 * fix OpenAPI / contract drift without changing runtime status codes.
 */

/** 404 from the group guard (assets disabled) and asset/ownership lookups. */
export const assetErrorResponses = {
  404: ErrorResponse,
};

/** 400 + 404 for `authOf` GETs with manual query validation. */
export const badRequestAssetResponses = {
  400: ErrorResponse,
  ...assetErrorResponses,
};

/** 401 + 404 for `withUserAuth` routes without manual input errors. */
export const authAssetResponses = {
  401: ErrorResponse,
  ...assetErrorResponses,
};

/** 400 + 401 + 404 for `withUserAuth` routes with manual validation. */
export const badRequestAuthAssetResponses = {
  400: ErrorResponse,
  401: ErrorResponse,
  ...assetErrorResponses,
};

/** 400 + 401 + 403 + 404 for signed-URL minting. */
export const signedUrlErrorResponses = {
  ...badRequestAuthAssetResponses,
  403: ErrorResponse,
};

/** 400 + 403 + 404 + 500 for encrypted-aware raw/download serving. */
export const serveRawErrorResponses = {
  400: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  500: ErrorResponse,
};

/** 400 + 403 + 404 for thumb/compressed preview serving. */
export const servePreviewErrorResponses = {
  400: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
};

/** 400 + 401 + 404 + 500 for transform upsert (`transformErrorResponse`). */
export const transformPutErrorResponses = {
  ...badRequestAuthAssetResponses,
  500: ErrorResponse,
};

/** 401 + 404 + 409 for ambiguous link deletion. */
export const linkDeleteErrorResponses = {
  ...authAssetResponses,
  409: ErrorResponse,
};

/** Exact local PATCH /assets/:id body (`jsonResponse({ id, ok: true })`). */
export const assetPatchResponse = t.Object({
  id: t.String(),
  ok: t.Literal(true,),
},);

/** Exact local POST /assets/:id/links body (`jsonCreated({ id })`). */
export const assetLinkCreatedResponse = t.Object({
  id: t.String(),
},);

/** Exact local POST /assets/:id/signed-url/:action body. */
export const signedUrlCreatedResponse = t.Object({
  url: t.String(),
  token: t.String(),
  expiresAt: t.Number(),
  action: t.String(),
},);

/** Empty 204 body shared by all DELETE routes. */
export const noContentResponse = t.Void();
