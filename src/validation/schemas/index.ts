// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Validation schema barrel.
 *
 * Re-exports the full public surface of the split schema modules
 * (formerly the flat `src/validation/schemas.ts` bank). Route handlers
 * import from `../validation/schemas` — this barrel keeps that path stable.
 * @module validation/schemas
 */

export * from "./primitives";
export * from "./chat";
export * from "./nsfw";
export * from "./invites";
export * from "./messages";
export * from "./assets";
export * from "./asset-tags";
export * from "./actors";
export * from "./users";
export * from "./admin";
export * from "./admin-backends";
export * from "./admin-llama-server";
export * from "./worlds";
export * from "./entities";
export * from "./story";
export * from "./quests";
export * from "./auth";
export * from "./settings";
export * from "./blog";
export * from "./character-systems";
export * from "./character-relations";
export * from "./story-items";
export * from "./story-items-preview";
export * from "./lore";
export * from "./world-state";
export * from "./canvas-scene";
export * from "./world-setup";
export * from "./wardrobe";
export * from "./api-keys";
export * from "./notifications";
export * from "./telemetry";
export * from "./admin-templates";
export * from "./templates";
export * from "./comfyui-builder";
export * from "./branch-merges";
export * from "./emotion-avatars";
export * from "./image-edit";
export * from "./comfyui-models";
export * from "./generation";
export * from "./rag";
export * from "./character-sources";
export * from "./character-updates";
