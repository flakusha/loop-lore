// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TypeBox schemas for the IVSS authoring surface: nullable request fields and
 * exact response payload shapes derived from the view helpers in
 * `authoring.ts` and the column nullability in `src/db/schema-generation.ts`.
 */
import { t, } from "elysia";

export const nullableText = () => t.Union([t.String(), t.Null(),],);

export const nullableNumber = () => t.Union([t.Number(), t.Null(),],);

export const scenarioSummaryFields = {
  id: t.String(),
  worldId: t.String(),
  title: t.String(),
  status: t.String(),
  updatedAt: t.String(),
};

export const scenarioSummarySchema = t.Object(scenarioSummaryFields,);

export const sceneFields = {
  id: t.String(),
  scenarioId: t.String(),
  sortOrder: t.Number(),
  locationId: nullableText(),
  mode: t.String(),
  durationFrames: t.Number(),
  fps: t.Number(),
  seed: nullableText(),
  status: t.String(),
  generatedAssetId: nullableText(),
  createdAt: t.String(),
  updatedAt: t.String(),
};

export const sceneSchema = t.Object(sceneFields,);

export const shotFields = {
  id: t.String(),
  sceneId: t.String(),
  sortOrder: t.Number(),
  startMs: t.Number(),
  endMs: t.Number(),
  description: t.String(),
  cutType: t.String(),
  cameraJson: nullableText(),
  narration: nullableText(),
};

export const shotSchema = t.Object(shotFields,);

export const fragmentFields = {
  id: t.String(),
  sceneId: t.String(),
  shotId: nullableText(),
  sortOrder: t.Number(),
  operation: t.String(),
  status: t.String(),
  workflowId: t.String(),
  workflowHash: t.String(),
  workflowVersion: nullableText(),
  nodeVersions: nullableText(),
  mode: nullableText(),
  seed: nullableText(),
  durationFrames: nullableNumber(),
  transition: t.String(),
  promptMessageId: nullableText(),
  promptSnapshot: nullableText(),
  galleryAssetId: nullableText(),
  caption: nullableText(),
  inputAssets: nullableText(),
  outputAssetId: nullableText(),
  latentAssetId: nullableText(),
  parentFragmentId: nullableText(),
  take: t.String(),
  cutInMs: t.Number(),
  cutOutMs: nullableNumber(),
  error: nullableText(),
  createdAt: t.String(),
  updatedAt: t.String(),
};

export const fragmentSchema = t.Object(fragmentFields,);

export const referenceFields = {
  id: t.String(),
  scenarioId: t.String(),
  sceneId: nullableText(),
  shotId: nullableText(),
  scope: t.String(),
  lane: t.String(),
  role: nullableText(),
  assetId: t.String(),
  sortOrder: t.Number(),
  trimInMs: nullableNumber(),
  trimOutMs: nullableNumber(),
  stream: nullableText(),
  createdAt: t.String(),
  updatedAt: t.String(),
};

export const referenceSchema = t.Object(referenceFields,);

export const docFields = {
  id: t.String(),
  scenarioId: t.String(),
  kind: t.String(),
  title: nullableText(),
  body: t.String(),
  version: t.Number(),
  createdAt: t.String(),
  updatedAt: t.String(),
};

export const docSchema = t.Object(docFields,);

export const scenarioDetailSchema = t.Object({
  ...scenarioSummaryFields,
  createdAt: t.String(),
  scenes: t.Array(t.Object({
    ...sceneFields,
    shots: t.Array(shotSchema,),
    fragments: t.Array(fragmentSchema,),
  },),),
  references: t.Array(referenceSchema,),
  docs: t.Array(docSchema,),
},);

export const okSchema = t.Object({ ok: t.Literal(true,), },);

export const reorderSchema = t.Array(t.Object({ id: t.String(), sortOrder: t.Number(), },),);
