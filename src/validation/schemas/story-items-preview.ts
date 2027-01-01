// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story items preview route validation schemas.
 */

import { t, } from "elysia";

export const GeneratedStoryItemPreviewResponse = t.Object({
  world_id: t.String(),
  name: t.String(),
  category: t.String(),
  rarity: t.String(),
  value: t.Number(),
  weight: t.Number(),
  name_conflict: t.Boolean(),
},);

export const GenerateStoryItemsPreviewResponse = t.Object({
  items: t.Array(GeneratedStoryItemPreviewResponse,),
},);
