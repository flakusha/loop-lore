// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Preset rows are the personality/template vocabulary: each must resolve by
 * id and may only reference section builders that actually exist.
 */
import { describe, expect, test, } from "bun:test";
import { findLlmTemplatePreset, LLM_TEMPLATE_PRESETS, } from "./presets";
import { PROMPT_SECTIONS, } from "./registry";

describe("LLM template presets", () => {
  test("ids are unique and every preset resolves by id", () => {
    const ids = LLM_TEMPLATE_PRESETS.map((preset,) => preset.id);
    expect(new Set(ids,).size,).toBe(ids.length,);
    for (const id of ids) {
      expect(findLlmTemplatePreset(id,)?.id,).toBe(id,);
    }
  });

  test("reviewer, teacher and pair ship as rows", () => {
    expect(findLlmTemplatePreset("preset-reviewer",)?.name,).toBe("Reviewer",);
    expect(findLlmTemplatePreset("preset-teacher",)?.name,).toBe("Teacher",);
    expect(findLlmTemplatePreset("preset-pair",)?.name,).toBe("Pair",);
  });

  test("every non-empty section identifier names a registered PROMPT_SECTIONS builder", () => {
    const registered = new Set(PROMPT_SECTIONS.map((section,) => section.name),);
    for (const preset of LLM_TEMPLATE_PRESETS) {
      for (const section of preset.sections) {
        if (section.identifier === "") { continue; }
        expect(registered.has(section.identifier,),).toBe(true,);
      }
    }
  });
});
