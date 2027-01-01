// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { DEFAULT_QUALITY_THRESHOLDS, STORY_TURN_STRATEGIES, } from "./types";

describe("story state types", () => {
  test("exposes the six backend turn strategies", () => {
    expect(STORY_TURN_STRATEGIES,).toEqual([
      "round_robin",
      "scene_based",
      "initiative",
      "quest_driven",
      "hybrid",
      "ai_selector",
    ],);
  });

  test("defaults quality thresholds to the documented gate values", () => {
    expect(DEFAULT_QUALITY_THRESHOLDS,).toEqual({
      accept: 70,
      regenerate: 40,
      escalate: 40,
      maxRegenerations: 3,
    },);
  });
});
