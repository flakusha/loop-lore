// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crafting System — Public API
 *
 * Re-exports all crafting services for use by routes and other modules.
 */
export {
  DiscoveryService,
  emitRecipeDiscovered,
  getDiscovery,
  hasDiscovery,
  insertDiscovery,
} from "./discovery";
export { CraftValidationError, } from "./errors";
export { CraftingProcessService, } from "./process";
export {
  getProgression,
  ProfessionsService,
  progressionBonuses,
  titleForLevel,
} from "./professions";
export type {
  AddSpecializationInput,
  CreateProfessionInput,
  Profession,
  ProfessionBonuses,
  ProfessionProgression,
  ProfessionSpecialization,
  ProfessionXpResult,
} from "./professions";
export { RecipesService, } from "./recipes";
export { StationsService, } from "./stations";
// TODO: Add these as they are implemented:
// export { QualityService, } from "./quality";
// export { GatheringService, } from "./gathering";
