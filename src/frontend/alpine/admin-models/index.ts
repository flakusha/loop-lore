// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { capabilitiesState, } from "./capabilities";
import { comparisonState, } from "./comparison";
import { fineTuneState, } from "./fine-tune";
import { newsState, } from "./news";
import { pluginState, } from "./plugins";
import { providerState, } from "./providers";
import { rankingState, } from "./ranking";
import { roleState, } from "./roles";
import { sdState, } from "./sd";
import type { ModelsState, } from "./types";

/**
 * Composed admin-models state.
 *
 * The five domain sub-states (provider/role/plugin/sd/capabilities) together
 * provide every member of `ModelsState`. We cast through `unknown` because
 * spreading five `Partial<ModelsState>` sources keeps each member optional in
 * TS's eyes, but at runtime the merge yields the complete object.
 */
export const adminModels = {
  ...providerState,
  ...roleState,
  ...pluginState,
  ...sdState,
  ...capabilitiesState,
  ...rankingState,
  ...fineTuneState,
  ...comparisonState,
  ...newsState,
} as unknown as ModelsState;
