// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/validation/schemas/character-updates.ts
//
// Schemas for the imported-character source-update routes
// (`GET /actors/:actorId/source-update` and its `/apply` POST):
// check the remote card for a newer version and diff text fields,
// then apply a selected subset of those fields locally.

import { t, } from "elysia";

/** Body of `POST /actors/:actorId/source-update/apply`. Field names are
 * the canonical card names (see TEXT_FIELDS in source-update-diff.ts);
 * membership is validated by the handler so an unknown field is a 400,
 * not a schema 422. */
export const SourceUpdateApplyBody = t.Object({
  fields: t.Array(t.String({ maxLength: 64, },),),
},);

/** One changed text field in a source-update diff (values truncated). */
export const SourceUpdateDiffEntry = t.Object({
  field: t.String(),
  localValue: t.String(),
  remoteValue: t.String(),
},);

/** `GET /actors/:actorId/source-update` 200 body. */
export const SourceUpdateResponse = t.Object({
  status: t.Union([
    t.Literal("current",),
    t.Literal("update_available",),
    t.Literal("unknown",),
  ],),
  localVersion: t.Union([t.String(), t.Null(),],),
  remoteVersion: t.Union([t.String(), t.Null(),],),
  sourceHost: t.String(),
  diff: t.Array(SourceUpdateDiffEntry,),
},);

/** `POST /actors/:actorId/source-update/apply` 200 body. */
export const SourceUpdateApplyResponse = t.Object({
  applied: t.Array(t.String(),),
  characterVersion: t.Union([t.String(), t.Null(),],),
},);
